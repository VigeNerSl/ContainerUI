/**
 * A database key shown as a `SlotStorage`: the stacks live in memory as `ItemStack`s and a change
 * schedules one write of the whole key, shared by every viewer in the script.
 */

import { ItemStack, system } from "@minecraft/server";
import { areItemsEqual, signal, type ItemView, type ReadonlySignal, type SlotStorage } from "../../core/index.js";
import { fromItemStack, toStorageStack } from "../items/itemConversion.js";
import { warn } from "./databaseLog.js";

/** What {@link ItemDatabase.storage} opens: the key and how many slots the window shows. */
export interface DatabaseStorageOptions {
    /** The key; one to 64 lowercase letters, digits, underscores or hyphens. */
    key: string;
    /** Slots the storage shows, 1 to 256. */
    size: number;
}

/** How a {@link DatabaseStorage} is built. */
interface DatabaseStorageInit {
    size: number;
    /** The saved stacks, longer than `size` when the key holds more. */
    initial: readonly (ItemStack | undefined)[];
    /** Writes the whole stack list; `true` when the key now holds it. */
    write: (items: readonly (ItemStack | undefined)[]) => boolean;
}

/** Identifies a shared storage. */
interface DatabaseStorageLookup {
    namespace: string;
    key: string;
}

/** One storage per namespace and key, for every viewer in the script. */
const sharedStorages = new Map<string, DatabaseStorage>();

const idOf = ({ namespace, key }: DatabaseStorageLookup): string => `${namespace}:${key}`;

/**
 * The shared storage for a key, when one is open.
 *
 * @param options The namespace and key.
 * @returns The storage every viewer shares, or `null`.
 */
export const findDatabaseStorage = (options: DatabaseStorageLookup): DatabaseStorage | null => {
    return sharedStorages.get(idOf(options)) ?? null;
};

/**
 * Creates the storage every viewer of a key shares. It stays until the world reloads, with the size
 * it was first opened with. Call it only when {@link findDatabaseStorage} found none.
 *
 * @param options The namespace, key, size, saved stacks and write callback.
 * @returns The new storage.
 */
export const createDatabaseStorage = (options: DatabaseStorageLookup & DatabaseStorageInit): DatabaseStorage => {
    const { namespace, key, size, initial, write } = options;
    const storage = new DatabaseStorage({ size, initial, write });
    sharedStorages.set(idOf({ namespace, key }), storage);
    return storage;
};

/** Own copies of the stacks, in a list at least `size` long. */
const copyStacks = (items: readonly (ItemStack | undefined)[], size: number): (ItemStack | undefined)[] => {
    return Array.from({ length: Math.max(size, items.length) }, (_unused, index) => items[index]?.clone());
};

/**
 * A database key as a live `SlotStorage`. The stacks are kept in memory; `set` writes them on the
 * next `system.run`, so many edits in one tick cost one write.
 */
export class DatabaseStorage implements SlotStorage {
    readonly #size: number;
    readonly #write: DatabaseStorageInit["write"];
    readonly #version = signal(0);
    /** The stacks by slot, plus saved slots past `size` that must not be dropped. */
    #stacks: (ItemStack | undefined)[];
    /** One view per slot until the slot changes. */
    readonly #views = new Map<number, ItemView | null>();
    #isDirty = false;
    #scheduledRun: number | null = null;

    /**
     * @param options `size`: slots shown. `initial`: the saved stacks. `write`: writes every slot.
     */
    constructor(options: DatabaseStorageInit) {
        const { size, initial, write } = options;
        this.#size = size;
        this.#write = write;
        this.#stacks = copyStacks(initial, size);
    }

    /** {@inheritDoc SlotStorage.size} */
    get size(): number {
        return this.#size;
    }

    /** {@inheritDoc SlotStorage.version} */
    get version(): ReadonlySignal<number> {
        return this.#version;
    }

    /** Whether a change is waiting for its write. */
    get isDirty(): boolean {
        return this.#isDirty;
    }

    /**
     * {@inheritDoc SlotStorage.get}
     *
     * A view is kept until its slot changes, so an unchanged slot returns the same object.
     */
    get(index: number): ItemView | null {
        this.#assertIndex(index);
        this.#version.value;
        if (this.#views.has(index)) return this.#views.get(index) ?? null;
        const view = fromItemStack(this.#stacks[index]);
        this.#views.set(index, view);
        return view;
    }

    /**
     * {@inheritDoc SlotStorage.set}
     *
     * The change is written once on the next `system.run`.
     */
    set(index: number, item: ItemView | null): void {
        this.#assertIndex(index);
        if (this.#isUnchanged(index, item)) return;
        const stack = toStorageStack(item);
        this.#stacks[index] = stack;
        // A view carrying its stack, or an empty slot, is kept; a described view is refreshed from
        // the stack on the next read, as the container storages do.
        if (item === null || item.native instanceof ItemStack) this.#views.set(index, item);
        else this.#views.delete(index);
        this.#isDirty = true;
        this.#scheduleWrite();
        this.#bumpVersion();
    }

    /**
     * Writes the key now when it holds an unwritten change.
     *
     * @returns Whether nothing is left to write.
     */
    flush(): boolean {
        if (!this.#isDirty) return true;
        if (!this.#write(this.#stacks.slice())) {
            warn("DatabaseStorage keeps the change and tries again on the next edit.");
            return false;
        }
        this.#isDirty = false;
        return true;
    }

    /**
     * Replaces the contents from the database, cancelling a pending write.
     *
     * @param items The stacks now saved under the key.
     */
    adopt(items: readonly (ItemStack | undefined)[]): void {
        this.#cancelWrite();
        this.#stacks = copyStacks(items, this.#size);
        this.#views.clear();
        this.#isDirty = false;
        this.#bumpVersion();
    }

    /** Empties the storage and cancels a pending write, after the key was deleted. */
    clear(): void {
        this.adopt([]);
    }

    /** Whether the slot already holds `item`: both empty, or `item` is its current view. */
    #isUnchanged(index: number, item: ItemView | null): boolean {
        const cached = this.#views.get(index);
        if (item === null) {
            if (this.#stacks[index] !== undefined) return false;
            if (cached !== null) this.#views.set(index, null);
            return true;
        }
        return cached !== undefined && cached === item && areItemsEqual(fromItemStack(this.#stacks[index]), item);
    }

    /** Schedules the one write this tick's edits share. */
    #scheduleWrite(): void {
        if (this.#scheduledRun !== null) return;
        this.#scheduledRun = system.run(() => {
            this.#scheduledRun = null;
            this.flush();
        });
    }

    /** Drops a scheduled write, so it cannot recreate a deleted key. */
    #cancelWrite(): void {
        if (this.#scheduledRun === null) return;
        system.clearRun(this.#scheduledRun);
        this.#scheduledRun = null;
    }

    #assertIndex(index: number): void {
        if (!Number.isInteger(index) || index < 0 || index >= this.#size) {
            throw new RangeError(`[DatabaseStorage] Slot index ${index} is outside 0..${this.#size - 1}.`);
        }
    }

    #bumpVersion(): void {
        this.#version.update((revision) => revision + 1);
    }
}
