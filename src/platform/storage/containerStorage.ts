/** A `SlotStorage` over a container resolved on demand: cached views, a version signal and an outside-change watch. */

import { ItemStack, type Container, type ContainerSlot } from "@minecraft/server";
import { areItemsEqual, signal, type ItemView, type ReadonlySignal, type SlotStorage } from "../../core/index.js";
import { createContainerWatcher, type ContainerWatcher } from "./containerWatch.js";
import { fromItemStack, toStorageStack } from "../items/itemConversion.js";
import { carriesContents, contentsFingerprintOf } from "../items/storageItems.js";
import { probeOfHandle, probeOfStack, slotHandlesOf } from "../scan/slotHandles.js";
import { isSameProbe, type SlotProbe } from "../scan/slotMatching.js";

/** A slot's view, with the probe of the stack it was read from or written as. */
interface CachedSlot {
    readonly view: ItemView | null;
    readonly probe: SlotProbe | null;
    /** Whether the item carries contents the probe cannot see; such a view needs a contents check. */
    readonly hasContents: boolean;
    /** A fingerprint of those contents, so an unchanged read can keep the view. */
    readonly contents: string | null;
}

const EMPTY_SLOT: CachedSlot = { view: null, probe: null, hasContents: false, contents: null };

/** Returns the live container, or `null` once it is gone. */
export type ContainerResolver = () => Container | null;

/**
 * A live `SlotStorage` over a container resolved on demand. The container itself is the
 * persistence. Subclasses supply the resolver and implement the hooks.
 */
export abstract class ContainerStorage implements SlotStorage {
    readonly #defaultWatchIntervalTicks: number;
    readonly #version = signal(0);
    readonly #watcher: ContainerWatcher;
    /** One view per slot until the slot changes; an item carrying contents is read again and checked every time. */
    readonly #cache = new Map<number, CachedSlot>();
    /** The slot each hidden-contents payload was handed out for, so only that slot's stale view is skipped. */
    readonly #nativeSlots = new WeakMap<ItemStack, number>();
    /** Slot handles for checking a cached view against its slot, kept while valid. */
    #handles: ContainerSlot[] | null = null;
    /** Whether the container's handles are invalid as soon as they are handed out, so slots are read instead. */
    #hasDeadHandles = false;
    #resolveContainer: ContainerResolver;
    /** Read failures report once per outage. */
    #hasReportedReadFailure = false;

    /**
     * @param resolveContainer The container, or `null` once it is gone.
     * @param defaultWatchIntervalTicks Ticks between watch passes when {@link startWatching} is given none.
     */
    protected constructor(resolveContainer: ContainerResolver, defaultWatchIntervalTicks: number) {
        this.#resolveContainer = resolveContainer;
        this.#defaultWatchIntervalTicks = defaultWatchIntervalTicks;
        this.#watcher = createContainerWatcher({
            resolveContainer: () => this._container(),
            onExternalChange: (changedSlots) => {
                this._onExternalChange(changedSlots.length);
                for (const index of changedSlots) this.#cache.delete(index);
                this.#bumpVersion();
            },
            onInvalid: () => {
                this.#forget();
                this._onInvalid();
            },
        });
    }

    /** Replaces the resolver, for a subclass that needs its own instance before it can build one. */
    protected _setContainerResolver(resolveContainer: ContainerResolver): void {
        this.#resolveContainer = resolveContainer;
    }

    /** The live container, or `null` once it is gone. */
    protected _container(): Container | null {
        return this.#resolveContainer();
    }

    /** Whether the container can be read. */
    get isValid(): boolean {
        return this._container() !== null;
    }

    /** {@inheritDoc SlotStorage.size} */
    get size(): number {
        // Tracked, so a render against a late container runs again.
        this.#version.value;
        return this._container()?.size ?? 0;
    }

    /** {@inheritDoc SlotStorage.version} */
    get version(): ReadonlySignal<number> {
        return this.#version;
    }

    /** Cost of the outside-change watch so far. */
    get watchStats(): { passes: number; totalMs: number } {
        return this.#watcher.stats;
    }

    /**
     * {@inheritDoc SlotStorage.get}
     *
     * The view is kept while the slot holds what it was read from, so an unchanged slot returns the
     * same object. A slot changed behind the storage's back — through a chest's own screen, or by
     * the player dropping an item — is read again, watched or not.
     *
     * The exception is an item that carries contents a probe cannot see, such as a shulker box or a
     * bundle: its contents can change without the slot's type, amount or name changing, so it is
     * read again on every call, and its view is kept only while a readable fingerprint is unchanged.
     */
    get(index: number): ItemView | null {
        this.#version.value;
        const cached = this.#cache.get(index);
        if (cached && !cached.hasContents && this.#isCurrentByHandle(index, cached)) return cached.view;

        const container = this._container();
        if (!container) {
            this.#reportReadFailure(`no container reading slot ${index}`);
            return null;
        }
        try {
            const stack = container.getItem(index);
            const probe = stack ? probeOfStack(stack) : null;
            const hasContents = stack !== undefined && carriesContents(stack);
            const contents = stack && hasContents ? contentsFingerprintOf(stack) : null;
            this.#hasReportedReadFailure = false;
            // Where no handle could tell, the read itself does: an unchanged slot keeps its view. As
            // with a handle, unchanged means the same type, amount and name: a change made elsewhere
            // to only the enchantments, durability, lore or data of a stack is seen with the next
            // change the probe sees. A stack carrying contents keeps its view only while those
            // contents, which the probe cannot see, are readable and unchanged too.
            if (cached && !hasContents && !cached.hasContents && isSameProbe(probe, cached.probe)) return cached.view;
            if (cached && cached.hasContents && hasContents && contents !== null && cached.contents === contents && isSameProbe(probe, cached.probe)) {
                return cached.view;
            }
            const view = fromItemStack(stack);
            if (view && hasContents) view.hasHiddenContents = true;
            if (view && hasContents && view.native instanceof ItemStack) this.#nativeSlots.set(view.native, index);
            this.#cache.set(index, { view, probe, hasContents, contents });
            return view;
        } catch (error) {
            this.#reportReadFailure(`slot ${index}: ${String(error)}`);
            return null;
        }
    }

    /**
     * {@inheritDoc SlotStorage.set}
     *
     * Writing an empty slot as empty, or writing back the view {@link get} returned for a slot that
     * still holds that item, changes nothing and notifies no one. For a slot holding contents, a
     * view with no payload, or one this storage handed out for that same slot, is skipped too: it
     * cannot bring other contents. Any other view is written, even when it looks the same.
     *
     * @throws {Error} When the container is gone.
     */
    set(index: number, item: ItemView | null): void {
        const container = this._container();
        if (!container) throw this._containerGone(index);
        if (this.#isUnchanged(container, index, item)) return;
        const stack = toStorageStack(item);
        container.setItem(index, stack);
        this.#remember(index, item, stack);
        this._onWritten(index, item);
        this.#bumpVersion();
    }

    /** Whether the slot already holds `item`: both empty, or `item` is its current view. */
    #isUnchanged(container: Container, index: number, item: ItemView | null): boolean {
        try {
            const current = container.getItem(index);
            if (item === null) {
                if (current !== undefined) return false;
                // Emptied behind the storage's back: the next read must not return what was there.
                this.#cache.set(index, EMPTY_SLOT);
                return true;
            }
            if (current && carriesContents(current)) {
                if (!areItemsEqual(fromItemStack(current), item)) return false;
                // A view with no payload cannot carry contents back, so writing it would only empty
                // them: it is skipped. A view of this slot may also be stale, and writing it back
                // would restore old contents: it is skipped too. Any other view is written, since
                // two look-alike items can hold different contents.
                return !(item.native instanceof ItemStack) || this.#nativeSlots.get(item.native) === index;
            }
            // Identity, not a look: two stacks that look alike can differ in data a view does not carry.
            return this.#cache.get(index)?.view === item && areItemsEqual(fromItemStack(current), item);
        } catch {
            return false;
        }
    }

    /**
     * Records a write. A view carrying its stack, or an empty slot, is kept; a described view is
     * dropped, so the next read returns the real item. The watch learns the stack that was written.
     */
    #remember(index: number, item: ItemView | null, stack: ItemStack | undefined): void {
        const probe = stack ? probeOfStack(stack) : null;
        const hasContents = stack !== undefined && carriesContents(stack);
        const contents = stack && hasContents ? contentsFingerprintOf(stack) : null;
        this.#watcher.record(index, probe);
        if (item === null || item.native instanceof ItemStack) {
            const view = item && hasContents && item.hasHiddenContents !== true ? { ...item, hasHiddenContents: true } : item;
            if (view && hasContents && view.native instanceof ItemStack) this.#nativeSlots.set(view.native, index);
            this.#cache.set(index, { view, probe, hasContents, contents });
            return;
        }
        this.#cache.delete(index);
    }

    /**
     * Whether a cached view still describes its slot, compared through a kept slot handle. A container
     * that hands out no usable handles answers `false`, and the slot is read once to tell.
     */
    #isCurrentByHandle(index: number, cached: CachedSlot): boolean {
        try {
            const handle = this.#handleAt(index);
            return handle !== undefined && isSameProbe(probeOfHandle(handle), cached.probe);
        } catch {
            return false;
        }
    }

    /**
     * A slot's handle, or `undefined` where there is none to use. The container is resolved again only
     * once the kept handles go invalid. A player's ender chest hands out handles that are invalid from
     * the start, measured in a world; such a container is read slot by slot from then on.
     */
    #handleAt(index: number): ContainerSlot | undefined {
        if (this.#hasDeadHandles) return undefined;
        if (!this.#handles?.[0]?.isValid) {
            const container = this._container();
            this.#handles = container ? slotHandlesOf(container, null) : null;
            this.#hasDeadHandles = container !== null && container.size > 0 && this.#handles?.[0]?.isValid === false;
            if (this.#hasDeadHandles) this.#handles = null;
        }
        return this.#handles?.[index];
    }

    /** Reports a change made outside this storage, such as by a command. */
    notifyExternalChange(): void {
        this.#forget();
        this.#watcher.reset();
        this.#bumpVersion();
    }

    /**
     * Starts, or joins, the outside-change watch. Reference-counted; call {@link stopWatching} on close.
     *
     * @param intervalTicks Ticks between checks.
     */
    startWatching(intervalTicks: number = this.#defaultWatchIntervalTicks): void {
        this.#watcher.start(intervalTicks);
    }

    /** Leaves the outside-change watch. */
    stopWatching(): void {
        this.#watcher.stop();
    }

    /** Stops the watch for good and forgets every view. */
    protected _dispose(): void {
        this.#watcher.dispose();
        this.#forget();
    }

    /** The error a write throws when the container is gone. */
    protected abstract _containerGone(index: number): Error;

    /** Called after a write reaches the container, before dependents hear of it. */
    protected _onWritten(_index: number, _item: ItemView | null): void {}

    /** Called when the watch finds slots changed outside, before the views are dropped. */
    protected _onExternalChange(_slotsChanged: number): void {}

    /** Called once when the watch finds the container gone, after the views are dropped. */
    protected _onInvalid(): void {}

    /** Called once per outage when a read fails. */
    protected _onReadFailure(_detail: string): void {}

    #reportReadFailure(detail: string): void {
        if (this.#hasReportedReadFailure) return;
        this.#hasReportedReadFailure = true;
        this._onReadFailure(detail);
    }

    /** Drops every cached view and slot handle. */
    #forget(): void {
        this.#cache.clear();
        this.#handles = null;
    }

    #bumpVersion(): void {
        this.#version.update((revision) => revision + 1);
    }
}
