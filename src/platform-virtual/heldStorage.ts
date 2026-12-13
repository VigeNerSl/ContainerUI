/**
 * A storage opened on an engine `VirtualContainer`: no entity, no click and no scan. The source keeps
 * the items, the virtual screen shows them as they are, and every change the owner makes is written
 * back in the tick it happens. The same {@link HeldSource} contract as the entity backend, so a
 * shulker box, an ender chest or a source of your own works unchanged.
 */

import { system, world, type ItemStack, type Player, type PlayerLeaveAfterEvent, type PlayerSpawnAfterEvent } from "@minecraft/server";
import { log } from "../core/logging/logger.js";
import { HELD_CLOSE_RETRY_TICKS } from "../platform/constants.js";
import { notifySafely } from "../platform/observer.js";
import { onUninstall, subscribeUntilUninstall } from "../platform/lifecycle.js";
import { isUnchanged, signatureOf } from "../platform/items/heldCompare.js";
import { addHeldKeyHolder, type HeldOpenEvent, type HeldOpenOptions, type HeldReport, type HeldSource } from "../platform/items/heldStorage.js";
import { createHeldItemRegistry, type HeldItemOptions } from "../platform/items/heldItemTrigger.js";
import { registerHeldSource, releaseLeftovers, stacksOf } from "../platform/items/heldRecovery.js";
import { enderChestSource, releaseShulkerBoxes, resumeEnderChest, resumeShulkerBox, shulkerBoxSource } from "../platform/items/heldSources.js";
import { HeldWriteThrough, type HeldSyncOutcome } from "../platform/items/heldWriteThrough.js";
import { spillToPlayer } from "../platform/items/itemSweeps.js";
import { playerById } from "../platform/world/entities.js";
import { openErrorReasonOf } from "./openErrors.js";
import { containerTitleFor, VIRTUAL_MAX_SIZE } from "./openVirtual.js";
import {
    getVirtualContainerAfterEvents,
    getVirtualContainerManager,
    type VirtualContainer,
    type VirtualContainerCloseAfterEvent,
    type VirtualContainerCloseReason,
    type VirtualContainerItemChangeAfterEvent,
} from "./virtualTypes.js";

/** Attempts to show a screen the engine defers while the player loads. */
const VIRTUAL_OPEN_MAX_ATTEMPTS = 200;

/** Ticks between deferred open attempts. */
const VIRTUAL_OPEN_RETRY_TICKS = 1;

/** How an engine close reason reads in the `closed` event. */
const CLOSE_REASON_DETAILS: Readonly<Record<VirtualContainerCloseReason, string>> = {
    PlayerClosed: "closed",
    PlayerDied: "died",
    PlayerLeft: "owner-left",
    PlayerSpectating: "spectating",
    ServerClosed: "server-closed",
    UserBusy: "user-busy",
};

/** What {@link openHeldStorage} takes. */
export interface VirtualHeldStorageOptions {
    /** Where the contents live; one source serves one open. */
    source: HeldSource;
    /** Title of the screen. Defaults to `"Storage"`. */
    title?: string | undefined;
    /** Observes every step. */
    onEvent?: ((event: HeldOpenEvent) => void) | undefined;
    /**
     * Accepted for source compatibility with the entity backend and ignored: a virtual screen opens
     * at once and never waits for a click.
     */
    clickWaitTicks?: number | undefined;
}

/** Open virtual storages, by owner and by container. */
const sessionsByPlayerId = new Map<string, VirtualHeldSession>();
const sessionsByContainer = new Map<VirtualContainer, VirtualHeldSession>();

let isInstalled = false;
let removeKeyHolder: (() => void) | null = null;

/** The close event's contents as a plain list; the engine's value has no iterator. */
const indexStacks = (items: ArrayLike<ItemStack | undefined>): (ItemStack | undefined)[] => {
    const stacks: (ItemStack | undefined)[] = [];
    for (let index = 0; index < items.length; index++) stacks.push(items[index]);
    return stacks;
};

/** Runs every registered release for a player who has no open of their own. */
const releaseLeftoversUnlessOpen = (player: Player): void => {
    if (sessionsByPlayerId.has(player.id)) return;
    releaseLeftovers(player);
};

/** Runs the registered releases for every player in the world. */
const releaseAllLeftovers = (): void => {
    world.getAllPlayers().forEach(releaseLeftoversUnlessOpen);
};

/** One storage open on a virtual container, from the request to the close. */
class VirtualHeldSession {
    readonly #playerId: string;
    readonly #source: HeldSource;
    readonly #options: Pick<HeldOpenOptions, "title" | "onEvent">;
    readonly #writeThrough: HeldWriteThrough;
    #state: "reading" | "open" | "closing" | "done" = "reading";
    #container: VirtualContainer | null = null;
    #closeReason = "closed";
    #openFailureDetail: string | null = null;
    #openResolve: ((isOpen: boolean) => void) | null = null;
    #openAttempts = VIRTUAL_OPEN_MAX_ATTEMPTS;
    #retryRunId: number | null = null;
    #syncRunId: number | null = null;
    #closeStacks: readonly (ItemStack | undefined)[] | null = null;
    #closingTicks = 0;
    #isSyncing = false;
    readonly #report: HeldReport = (step, detail) => this.#emit({ kind: "step", step, ...(detail === undefined ? {} : { detail }) });

    constructor({ player, source, options }: { player: Player; source: HeldSource; options: Pick<HeldOpenOptions, "title" | "onEvent"> }) {
        this.#playerId = player.id;
        this.#source = source;
        this.#options = options;
        this.#writeThrough = new HeldWriteThrough({
            source: this.#source,
            report: this.#report,
            ownerOf: () => playerById(this.#playerId),
            readStacks: () => {
                const container = this.#screen();
                return container ? stacksOf(container) : null;
            },
            clearScreen: (index) => {
                const container = this.#screen();
                if (!container) return;
                if (index === undefined) container.clearAll();
                else container.setItem(index, undefined);
            },
            giveBack: (owner, stack) => spillToPlayer(owner)(stack),
            onLostSource: ({ isDeath, error }) => {
                this.#forget();
                this.#closeContainer();
                this.#release();
                this.#emit({ kind: "closed", detail: isDeath ? "reason=died" : `reason=source-lost error=${String(error)}` });
            },
            isDeath: () => this.#state === "closing" && this.#closeReason === "died",
            onRefused: (refused) => this.#emit({ kind: "refused", detail: `slots=${refused.join(",")}` }),
        });
    }

    /** The open container, or `null` once it is gone. */
    #screen(): VirtualContainer | null {
        return this.#container?.isValid ? this.#container : null;
    }

    /** Whether this open, not yet ended, is the one its source names `key`. */
    holdsKey(key: string): boolean {
        return this.#state !== "done" && this.#keyOf() === key;
    }

    /**
     * Reads the source, fills a container of the needed size, and shows it at once.
     *
     * @returns Whether the screen is open.
     */
    async begin(player: Player): Promise<boolean> {
        sessionsByPlayerId.set(this.#playerId, this);
        let read: (ItemStack | undefined)[] | undefined;
        try {
            read = await this.#source.read(player, this.#report);
        } catch (error) {
            return this.#abort(`read-failed error=${String(error)}`);
        }
        // Ended during the read: whoever ended it released the source and forgot the session.
        if (this.#state !== "reading") return false;
        const owner = playerById(this.#playerId);
        if (!owner) return this.#abort("the owner left");
        if (!read) return this.#abort("nothing was read");
        if (read.length > VIRTUAL_MAX_SIZE) return this.#abort(`source-too-big slots=${read.length}`);
        let problem: string | undefined;
        try {
            problem = this.#source.prepare?.(owner);
        } catch (error) {
            problem = `prepare-failed error=${String(error)}`;
        }
        if (problem) return this.#abort(problem);

        const size = Math.max(1, read.length);
        const manager = getVirtualContainerManager();
        if (!manager) return this.#abort("virtual containers are unavailable");
        let container: VirtualContainer;
        try {
            container = manager.create({ size, title: containerTitleFor(size, this.#options.title ?? "Storage") });
        } catch (error) {
            return this.#abort(`create-failed error=${String(error)}`);
        }
        this.#container = container;
        sessionsByContainer.set(container, this);

        try {
            read.forEach((stack, index) => {
                if (stack) container.setItem(index, stack);
            });
            this.#writeThrough.remember(stacksOf(container));
        } catch (error) {
            return this.#abort(`fill-failed error=${String(error)}`);
        }

        const isOpen = await this.#show(owner);
        if (!isOpen) {
            if (this.#isDone()) return false;
            return this.#abort(this.#openFailureDetail ?? "the screen could not open");
        }
        if (this.#state !== "reading") return false;
        this.#state = "open";
        this.#syncRunId = system.runInterval(() => this.#tick(), 1);
        this.#emit({ kind: "opened" });
        return true;
    }

    /** A change in the screen's slots: the same tick's write-through, before the next tick. */
    notifyChanged(): void {
        if (this.#state !== "open") return;
        this.#sync({ isClosing: false });
    }

    /** The engine close: one last write from its contents, then the source is released. */
    notifyClosed({ reason, items }: VirtualContainerCloseAfterEvent): void {
        if (this.#state === "done") return;
        // The owner left: their last tick cannot be written, so the storage keeps what was last written.
        if (reason === "PlayerLeft") {
            this.#finish("owner-left", false);
            return;
        }
        this.#closeReason = CLOSE_REASON_DETAILS[reason] ?? "closed";
        this.#state = "closing";
        this.#stopTicker();
        this.#closeStacks = indexStacks(items);
        this.#advanceClose();
    }

    /** The owner leaves without a close event: the storage keeps what was last written. */
    notifyOwnerLeft(): void {
        if (this.#state === "done") return;
        if (this.#state === "reading") {
            this.#abort("owner-left");
            return;
        }
        this.#finish("owner-left", false);
    }

    /** Ends the open for an uninstall: the last change is written where it still can be. */
    end(reason: string): void {
        if (this.#state === "done") return;
        if (this.#state === "reading") {
            this.#abort(reason);
            return;
        }
        if (this.#state === "open") {
            this.#state = "closing";
            this.#stopTicker();
        }
        const outcome = this.#sync({ isClosing: true, stacks: this.#closeStacks ?? undefined });
        if (this.#isDone()) return;
        if (outcome === "retry") this.#warnCloseRetry();
        this.#finish(reason, true);
    }

    /**
     * Every tick while open: the write-through. A closing screen retries the close event's contents
     * until the source takes them, or gives up. A screen the engine has already invalidated waits for
     * its close event, whose contents are the last write; nothing is read from it here.
     */
    #tick(): void {
        if (this.#state === "open") {
            this.#sync({ isClosing: false });
            return;
        }
        if (this.#state === "closing") this.#advanceClose();
    }

    /**
     * Writes the close event's contents once more. A source that cannot take them now is retried
     * every tick for a while; once the owner is gone or the attempts run out, it is released and a
     * warning names the slots the source never took.
     */
    #advanceClose(): void {
        this.#closingTicks++;
        const outcome = this.#sync({ isClosing: true, stacks: this.#closeStacks ?? undefined });
        if (this.#isDone()) return;
        if (outcome !== "retry") {
            this.#finish(this.#closeReason, false);
            return;
        }
        const owner = playerById(this.#playerId);
        if (owner && this.#closingTicks < HELD_CLOSE_RETRY_TICKS) {
            if (this.#syncRunId === null) this.#syncRunId = system.runInterval(() => this.#tick(), 1);
            return;
        }
        this.#warnCloseRetry();
        this.#finish(this.#closeReason, false);
    }

    /** Names the slots the close left unwritten, from its event or the screen, once every retry failed. */
    #warnCloseRetry(): void {
        const written = this.#writeThrough.written;
        const container = this.#screen();
        const stacks = this.#closeStacks ?? (container ? stacksOf(container) : []);
        const differing = stacks.flatMap((stack, index) =>
            isUnchanged({ current: stack, written: written[index], signature: signatureOf(written[index]) }) ? [] : [index],
        );
        log({ level: "warn", source: "storage", message: `virtual-held-close-retry-failed slots=${differing.join(",")}` });
    }

    /**
     * Writes what the owner changed into the source, unless a write is already running: our own
     * refused-slot write fires another change event while it runs.
     */
    #sync({ isClosing, stacks }: { isClosing: boolean; stacks?: readonly (ItemStack | undefined)[] | undefined }): HeldSyncOutcome {
        if (this.#isSyncing) return "unchanged";
        this.#isSyncing = true;
        try {
            return this.#writeThrough.sync({ isClosing, stacks });
        } finally {
            this.#isSyncing = false;
        }
    }

    /** Shows the screen, retrying only the refusals the engine gives while a player loads. */
    #show(player: Player): Promise<boolean> {
        return new Promise((resolve) => {
            this.#openResolve = resolve;
            this.#openAttempts = VIRTUAL_OPEN_MAX_ATTEMPTS;
            this.#attemptOpen(player);
        });
    }

    #attemptOpen(player: Player): void {
        if (this.#state !== "reading") {
            this.#settleOpen(false);
            return;
        }
        try {
            this.#container?.open(player);
            this.#settleOpen(true);
        } catch (error) {
            const reason = openErrorReasonOf(error);
            if ((reason === "PlayerNotReady" || reason === "PreviousScreenClosing") && --this.#openAttempts > 0) {
                this.#retryRunId = system.runTimeout(() => {
                    this.#retryRunId = null;
                    const owner = playerById(this.#playerId);
                    if (!owner) {
                        this.#settleOpen(false);
                        return;
                    }
                    this.#attemptOpen(owner);
                }, VIRTUAL_OPEN_RETRY_TICKS);
                return;
            }
            this.#openFailureDetail = `open-failed reason=${reason}`;
            this.#settleOpen(false);
        }
    }

    #settleOpen(isOpen: boolean): void {
        const resolve = this.#openResolve;
        this.#openResolve = null;
        resolve?.(isOpen);
    }

    #stopTicker(): void {
        if (this.#syncRunId === null) return;
        system.clearRun(this.#syncRunId);
        this.#syncRunId = null;
    }

    /** Whether the open has ended: a call, so a write that ends it is seen. */
    #isDone(): boolean {
        return this.#state === "done";
    }

    #finish(reason: string, shouldClose: boolean): void {
        if (this.#state === "done") return;
        // Leave the maps before the engine is asked to close, so its close event finds no session.
        this.#forget();
        if (shouldClose) this.#closeContainer();
        this.#release();
        this.#emit({ kind: "closed", detail: `reason=${reason}` });
    }

    /** Nothing was opened: the source is released. @returns `false`, for `begin` to return. */
    #abort(detail: string): false {
        this.#release();
        this.#emit({ kind: "aborted", detail });
        this.#forget();
        return false;
    }

    #closeContainer(): void {
        const container = this.#container;
        if (!container) return;
        try {
            container.close();
        } catch (error) {
            log({ level: "warn", source: "storage", message: `virtual-held-close-failed error=${String(error)}` });
        }
    }

    #release(): void {
        const owner = playerById(this.#playerId);
        if (!owner) return;
        try {
            this.#source.release?.(owner);
        } catch (error) {
            log({ level: "warn", source: "storage", message: `held-release-failed kind=${this.#source.kind} error=${String(error)}` });
        }
    }

    #keyOf(): string | undefined {
        try {
            return this.#source.key?.();
        } catch (error) {
            log({ level: "warn", source: "storage", message: `held-key-failed kind=${this.#source.kind} error=${String(error)}` });
            return undefined;
        }
    }

    #forget(): void {
        this.#state = "done";
        this.#stopTicker();
        if (this.#retryRunId !== null) {
            system.clearRun(this.#retryRunId);
            this.#retryRunId = null;
        }
        this.#settleOpen(false);
        const container = this.#container;
        if (container && sessionsByContainer.get(container) === this) sessionsByContainer.delete(container);
        if (sessionsByPlayerId.get(this.#playerId) === this) sessionsByPlayerId.delete(this.#playerId);
    }

    #emit(event: HeldOpenEvent): void {
        notifySafely(this.#options.onEvent, event);
    }
}

/** A change in a virtual container: only this backend's open screens are written. */
const onItemChange = (vigenersl: VirtualContainerItemChangeAfterEvent): void => {
    const { container } = vigenersl;
    sessionsByContainer.get(container)?.notifyChanged();
};

/** A virtual screen closing: only this backend's open screens are written and released. */
const onEngineClose = (vigenersl: VirtualContainerCloseAfterEvent): void => {
    sessionsByContainer.get(vigenersl.container)?.notifyClosed(vigenersl);
};

/** A player who joins: what an open cut short left on them is undone, unless one is under way. */
const onPlayerSpawn = (vigenersl: PlayerSpawnAfterEvent): void => {
    const { initialSpawn, player: joined } = vigenersl;
    if (!initialSpawn) return;
    const playerId = joined.id;
    system.run(() => {
        const player = playerById(playerId);
        if (player) releaseLeftoversUnlessOpen(player);
    });
};

/** A player who leaves mid-open: the storage keeps what was last written. */
const onPlayerLeave = (vigenersl: PlayerLeaveAfterEvent): void => {
    const { playerId } = vigenersl;
    sessionsByPlayerId.get(playerId)?.notifyOwnerLeft();
};

/**
 * Subscribes virtual storages to the engine's virtual-container events and settles what a restart or
 * a player who left cut short. Idempotent; `openHeldStorage` and `installHeldItem` call it.
 */
const installVirtualHeld = (): void => {
    if (isInstalled) return;
    isInstalled = true;
    onUninstall(() => {
        isInstalled = false;
        removeKeyHolder?.();
        removeKeyHolder = null;
        [...sessionsByContainer.values()].forEach((session) => session.end("uninstalled"));
        sessionsByContainer.clear();
        sessionsByPlayerId.clear();
    });
    // The shulker box source asks whether a marked box is held by an open: virtual sessions count too.
    removeKeyHolder = addHeldKeyHolder((key) => [...sessionsByContainer.values()].some((session) => session.holdsKey(key)));

    registerHeldSource("shulker", { release: releaseShulkerBoxes, resume: resumeShulkerBox });
    registerHeldSource("ender", { release: () => undefined, resume: resumeEnderChest });

    const events = getVirtualContainerAfterEvents();
    if (!events) {
        log({ level: "warn", source: "storage", message: "virtual-held-events-unavailable" });
    } else {
        subscribeUntilUninstall(events.virtualContainerItemChange, onItemChange);
        subscribeUntilUninstall(events.virtualContainerClose, onEngineClose);
    }
    subscribeUntilUninstall(world.afterEvents.playerSpawn, onPlayerSpawn);
    subscribeUntilUninstall(world.afterEvents.playerLeave, onPlayerLeave);
    // A shulker box left marked and locked by a restart, or by a player who left with it open. The
    // pack may install this before the world loads, where `getAllPlayers` throws: wait for the tick.
    system.run(releaseAllLeftovers);
};

const registry = createHeldItemRegistry({
    isBusy: (playerId) => sessionsByPlayerId.has(playerId),
    open: ({ player, source, options }) => {
        void new VirtualHeldSession({ player, source, options: { title: options.title, onEvent: options.onEvent } }).begin(player);
    },
});

/**
 * Registers an item that opens a virtual storage at once when the player starts sneaking with it in
 * hand: no entity, no click. Call it once per kind of item, at startup; the first registered item
 * that matches opens.
 *
 * @param options Which items, and the source of the storage for each open.
 * @example
 * installHeldItem({
 *     matches: (item) => item.typeId === "addon:backpack",
 *     source: (player, item) => backpackSource(item),
 *     title: "Backpack",
 * });
 */
export const installHeldItem = (options: HeldItemOptions): void => {
    installVirtualHeld();
    registry.add(options);
};

/**
 * Opens a storage on a virtual container at once: the screen is the engine's own chest, the source
 * keeps the items, and every change is written back as it happens. A `clickWaitTicks` is accepted for
 * compatibility and ignored.
 *
 * @param player The owner.
 * @param options The source, title and observer.
 * @returns Whether the screen is open; `false` when the player has a storage open already, or the
 * source could not be read or held.
 * @example
 * world.afterEvents.itemUse.subscribe((vigenersl) => {
 *     const { source: player, itemStack } = vigenersl;
 *     if (itemStack.typeId === "minecraft:ender_chest") void openHeldStorage(player, { source: enderChestSource() });
 * });
 */
export const openHeldStorage = (player: Player, options: VirtualHeldStorageOptions): Promise<boolean> => {
    if (sessionsByPlayerId.has(player.id)) return Promise.resolve(false);
    installVirtualHeld();
    const { source, title, onEvent } = options;
    return new VirtualHeldSession({ player, source, options: { title, onEvent } }).begin(player);
};

export { enderChestSource, registerHeldSource, shulkerBoxSource };
export type { HeldItemOptions } from "../platform/items/heldItemTrigger.js";
export type { HeldKind, HeldRelease, HeldResume } from "../platform/items/heldRecovery.js";
export type { HeldOpenEvent, HeldOpenOptions, HeldReport, HeldSource, HeldWriteResult } from "../platform/items/heldStorage.js";
