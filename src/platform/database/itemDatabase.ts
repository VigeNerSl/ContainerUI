/**
 * A keyed item database over {@link StructureVault}: a dynamic property names each key's live
 * structure, and a write switches it only after the new one is saved.
 */

import { world, type ItemStack } from "@minecraft/server";
import { DATABASE_STORAGE_SIZE } from "../constants.js";
import {
    findDatabaseStorage,
    createDatabaseStorage,
    type DatabaseStorage,
    type DatabaseStorageOptions,
} from "./databaseStorage.js";
import { StructureVault } from "./structureVault.js";
import { warn } from "./databaseLog.js";

/** One to 64 lowercase letters, digits, underscores or hyphens. */
const KEY_PATTERN = /^[a-z0-9_-]{1,64}$/;
/** One to 32 lowercase letters, digits or underscores. */
const NAMESPACE_PATTERN = /^[a-z0-9_]{1,32}$/;
/** Prefix of the dynamic property that names the live copy of every key. */
const PROPERTY_PREFIX = "vigenersl_db:";
/** The property value: `a` or `b`, then the number of saved slots. */
const ENTRY_PATTERN = /^([ab]):(\d{1,3})$/;

/** Options of {@link ItemDatabase}. */
export interface ItemDatabaseOptions {
    /** Separates this database's keys from another database's. */
    namespace: string;
}

/** Which copy is live and how many slots it holds. */
interface DatabaseEntry {
    readonly copy: "a" | "b";
    readonly length: number;
}

/** The world structures every database shares. */
const vault = new StructureVault();

/**
 * A keyed store for item stacks. Every call reads or writes at once: no cache and no write queue, so
 * nothing sits unsaved when the world closes.
 *
 * @example
 * const db = new ItemDatabase({ namespace: "shop" });
 * await db.ready();
 * db.set("player_-4294967295", items);
 */
export class ItemDatabase {
    readonly #namespace: string;
    readonly #propertyPrefix: string;
    readonly #structurePrefix: string;

    /**
     * @param options `namespace`: separates this database's keys from another database's.
     * @throws {RangeError} When the namespace is not one to 32 lowercase letters, digits or underscores.
     */
    constructor(options: ItemDatabaseOptions) {
        const { namespace } = options;
        if (!NAMESPACE_PATTERN.test(namespace)) {
            throw new RangeError(
                `[ContainerUI] ItemDatabase namespace "${namespace}" is not 1 to 32 lowercase letters, digits or underscores.`,
            );
        }
        this.#namespace = namespace;
        this.#propertyPrefix = `${PROPERTY_PREFIX}${namespace}:`;
        this.#structurePrefix = `${namespace}.`;
    }

    /**
     * Prepares the shared storage point.
     *
     * @returns Whether the database can be used.
     */
    ready(): Promise<boolean> {
        return vault.ready();
    }

    /**
     * Opens a key as a `SlotStorage` for a window. Every viewer of the key shares one storage.
     *
     * @param options `key`: the key. `size`: slots to show, 1 to 256.
     * @returns The storage, or `null` when the database is not ready, the key or size is bad, the
     * saved data cannot be read, or the key is already open with another size.
     */
    storage(options: DatabaseStorageOptions): DatabaseStorage | null {
        const { key, size } = options;
        if (!vault.isReady) {
            warn(`ItemDatabase is not ready; cannot open key "${key}".`);
            return null;
        }
        if (!this.#acceptsKey(key, "open")) return null;
        if (!Number.isInteger(size) || size < 1 || size > DATABASE_STORAGE_SIZE) {
            warn(`ItemDatabase key "${key}" cannot open with ${size} slots; it must be 1 to ${DATABASE_STORAGE_SIZE}.`);
            return null;
        }

        const lookup = { namespace: this.#namespace, key };
        const existing = findDatabaseStorage(lookup);
        if (existing) {
            if (existing.size === size) return existing;
            warn(`ItemDatabase key "${key}" is already open with ${existing.size} slots; ${size} is refused.`);
            return null;
        }

        const entry = this.#entryOf(key);
        const initial = entry ? this.#readEntry(key, entry) : [];
        // Never start empty over data that failed to load.
        if (!initial || (!entry && this.#hasSavedData(key))) {
            warn(`ItemDatabase key "${key}" could not be read; it is not opened.`);
            return null;
        }

        return createDatabaseStorage({
            ...lookup,
            size,
            initial,
            write: (items) => this.#writeKey(key, items),
        });
    }

    /**
     * Writes a key's stacks, replacing what it held.
     *
     * @param key The key; one to 64 lowercase letters, digits, underscores or hyphens.
     * @param items The stacks by slot; at most 256.
     * @returns Whether the write succeeded.
     */
    set(key: string, items: readonly (ItemStack | undefined)[]): boolean {
        if (!this.#acceptsKey(key, "write")) return false;
        if (items.length > DATABASE_STORAGE_SIZE) {
            warn(`ItemDatabase key "${key}" holds ${items.length} stacks; at most ${DATABASE_STORAGE_SIZE} fit.`);
            return false;
        }
        const storage = findDatabaseStorage({ namespace: this.#namespace, key });
        // Write first: a failed write leaves the open storage as it was.
        if (!this.#writeKey(key, items)) return false;
        storage?.adopt(items);
        return true;
    }

    /**
     * Reads a key's stacks as fresh copies. An open storage's pending change is written first.
     *
     * @param key The key.
     * @returns The stacks in the saved length, or `null` when the key is missing, its data cannot
     * be read or a pending change cannot be written.
     */
    get(key: string): (ItemStack | undefined)[] | null {
        if (!this.#acceptsKey(key, "read")) return null;
        // A change that cannot be written would be missing from what is read.
        if (findDatabaseStorage({ namespace: this.#namespace, key })?.flush() === false) return null;
        const entry = this.#entryOf(key);
        return entry ? this.#readEntry(key, entry) : null;
    }

    /**
     * Whether a key is saved.
     *
     * @param key The key.
     * @returns Whether the key holds data.
     */
    has(key: string): boolean {
        if (!this.#acceptsKey(key, "check")) return false;
        return this.#entryOf(key) !== null;
    }

    /**
     * Removes a key and the structure it holds.
     *
     * @param key The key.
     * @returns Whether the key existed and was removed.
     */
    delete(key: string): boolean {
        if (!this.#acceptsKey(key, "delete")) return false;
        const storage = findDatabaseStorage({ namespace: this.#namespace, key });
        const entry = this.#entryOf(key);
        if (!entry) {
            if (!storage) return false;
            storage.clear();
            return true;
        }
        if (!vault.isReady) {
            warn(`ItemDatabase is not ready; cannot delete key "${key}".`);
            return false;
        }
        try {
            world.setDynamicProperty(this.#propertyOf(key), undefined);
        } catch (error) {
            warn(`ItemDatabase key "${key}" could not be cleared: ${String(error)}`);
            return false;
        }
        vault.remove(this.#structureIdOf(key, entry.copy));
        // After the key is gone: cancels the pending write, so it cannot bring the key back.
        storage?.clear();
        return true;
    }

    /**
     * Every key in this namespace.
     *
     * @returns The keys.
     */
    keys(): string[] {
        return world
            .getDynamicPropertyIds()
            .filter((identifier) => identifier.startsWith(this.#propertyPrefix))
            .map((identifier) => identifier.slice(this.#propertyPrefix.length))
            .filter((key) => KEY_PATTERN.test(key));
    }

    /** Writes a key's stacks into the spare copy, then makes it live. */
    #writeKey(key: string, items: readonly (ItemStack | undefined)[]): boolean {
        const entry = this.#entryOf(key);
        const copy = entry?.copy === "a" ? "b" : "a";
        if (!vault.write({ structureId: this.#structureIdOf(key, copy), items })) return false;
        try {
            world.setDynamicProperty(this.#propertyOf(key), `${copy}:${items.length}`);
        } catch (error) {
            warn(`ItemDatabase key "${key}" could not switch to its new copy: ${String(error)}`);
            return false;
        }
        if (entry) vault.remove(this.#structureIdOf(key, entry.copy));
        return true;
    }

    /** Whether a key may be used, warning when it may not. */
    #acceptsKey(key: string, action: string): boolean {
        if (KEY_PATTERN.test(key)) return true;
        warn(
            `ItemDatabase cannot ${action} "${key}": a key is 1 to 64 lowercase letters, digits, underscores or hyphens.`,
        );
        return false;
    }

    /** Whether the key names saved data, even when that data cannot be read. */
    #hasSavedData(key: string): boolean {
        try {
            return world.getDynamicProperty(this.#propertyOf(key)) !== undefined;
        } catch {
            return true;
        }
    }

    /** The saved stacks of a key's live copy, or `null` when they cannot be read. */
    #readEntry(key: string, entry: DatabaseEntry): (ItemStack | undefined)[] | null {
        const items = vault.read(this.#structureIdOf(key, entry.copy));
        return items ? items.slice(0, entry.length) : null;
    }

    /** The live copy and length of a key, or `null` when it holds nothing valid. */
    #entryOf(key: string): DatabaseEntry | null {
        try {
            const raw = world.getDynamicProperty(this.#propertyOf(key));
            if (typeof raw !== "string") return null;
            const match = ENTRY_PATTERN.exec(raw);
            if (!match) return null;
            const copy = match[1];
            if (copy !== "a" && copy !== "b") return null;
            const length = Number(match[2]);
            if (length > DATABASE_STORAGE_SIZE) return null;
            return { copy, length };
        } catch (error) {
            warn(`ItemDatabase key "${key}" could not be read: ${String(error)}`);
            return null;
        }
    }

    #propertyOf(key: string): string {
        return `${this.#propertyPrefix}${key}`;
    }

    #structureIdOf(key: string, copy: "a" | "b"): string {
        return `${this.#structurePrefix}${key}.${copy}`;
    }
}
