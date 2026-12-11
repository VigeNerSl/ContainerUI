/** The shared window code for virtual storages: one shared storage, one window per viewer. */

import type { Player } from "@minecraft/server";
import { h, StorageSlots, type Child, type SlotStorage } from "../core/index.js";
import { log } from "../core/logging/logger.js";
import { openVirtualContainer, type VirtualContainerSession } from "./openVirtual.js";

/** Largest virtual window. */
const MAX_WINDOW_SIZE = 54;

/** A storage a virtual window mirrors: live, watchable and telling when it is gone. */
export interface VirtualStorageSource extends SlotStorage {
    /** Starts, or joins, the outside-change watch. */
    startWatching(): void;
    /** Leaves the outside-change watch. */
    stopWatching(): void;
    /** Called once when the storage is gone. */
    onInvalidated(handler: () => void): void;
}

/** What a title function receives: the window does not exist yet, so there is nothing to close. */
export interface VirtualStorageTitleContext {
    /** The block's whole storage, shared by all viewers. */
    readonly storage: SlotStorage;
    /** The viewer. */
    readonly player: Player;
    /** Storage slots. */
    readonly size: number;
    /** Window slots. */
    readonly windowSize: number;
}

/** What a window's `render` receives. */
export interface VirtualStorageContext extends VirtualStorageTitleContext {
    /** Closes this player's window. */
    readonly close: () => void;
}

/** Presentation options shared by every virtual storage. */
export interface VirtualStorageOptions {
    /** Window slots, 1 to 54. Defaults to the storage size, capped at 54. */
    windowSize?: number | undefined;
    /** Title, or a function of the open. */
    title?: string | ((context: VirtualStorageTitleContext) => string) | undefined;
    /** The whole window tree. Without it a plain mirror of the storage is shown. */
    render?: ((context: VirtualStorageContext) => Child) | undefined;
}

/**
 * Checks a window size.
 *
 * @throws {RangeError} For a size outside 1 to 54.
 */
export const assertWindowSize = (windowSize: number): void => {
    if (!Number.isInteger(windowSize) || windowSize < 1 || windowSize > MAX_WINDOW_SIZE) {
        throw new RangeError(
            `[ContainerUI] A virtual window holds 1 to ${MAX_WINDOW_SIZE} slots; ${windowSize} is out of range.`,
        );
    }
};

/**
 * The window size an option asks for: the option, or the storage size capped at 54.
 *
 * @throws {RangeError} For a window size outside 1 to 54.
 */
export const resolveWindowSize = (size: number, windowSize: number | undefined): number => {
    const resolved = windowSize ?? Math.min(size, MAX_WINDOW_SIZE);
    assertWindowSize(resolved);
    return resolved;
};

/** A plain mirror of the storage's first slots, used when no `render` is given. */
const PlainStorageWindow = ({ storage, count }: { storage: SlotStorage; count: number }): Child => {
    return h(StorageSlots, { storage, index: 0, count });
};

/** What a new window session needs. */
interface VirtualStorageSessionOptions {
    readonly storage: VirtualStorageSource;
    readonly size: number;
    readonly windowSize: number;
    readonly title: VirtualStorageOptions["title"];
    readonly render: VirtualStorageOptions["render"];
    readonly remove: (session: VirtualStorageSession) => void;
    readonly onDispose?: (() => void) | undefined;
}

/** Every window over one shared storage. */
export class VirtualStorageSession {
    readonly storage: VirtualStorageSource;
    readonly size: number;
    readonly windowSize: number;
    readonly title: VirtualStorageOptions["title"];
    readonly render: VirtualStorageOptions["render"];
    readonly viewers = new Map<string, VirtualContainerSession>();

    readonly #remove: (session: VirtualStorageSession) => void;
    readonly #onDispose: (() => void) | undefined;
    #isWatching = false;
    #isDisposed = false;

    constructor(options: VirtualStorageSessionOptions) {
        this.storage = options.storage;
        this.size = options.size;
        this.windowSize = options.windowSize;
        this.title = options.title;
        this.render = options.render;
        this.#remove = options.remove;
        this.#onDispose = options.onDispose;
    }

    /**
     * Shows the window to `player`, unless they already have this storage's window open.
     *
     * @returns `true` once the screen is open, `false` when the engine refuses it.
     */
    open(player: Player): boolean {
        if (this.#isDisposed) return false;
        if (this.viewers.has(player.id)) return true;

        this.#startWatching();
        // The tree may render before `openVirtualContainer` returns, so `close` reads the holder.
        const holder: { current: VirtualContainerSession | null } = { current: null };
        try {
            holder.current = openVirtualContainer(player, () => this.#windowTree(player, () => holder.current?.close()), {
                size: this.windowSize,
                title: this.#titleFor(player),
            });
        } catch (error) {
            log({
                level: "warn",
                source: "surface",
                message: `[ContainerUI] Could not open a virtual storage window: ${String(error)}`,
                detail: error,
            });
            if (this.viewers.size === 0) this.dispose();
            return false;
        }

        const opened = holder.current;
        if (!opened) {
            if (this.viewers.size === 0) this.dispose();
            return false;
        }
        this.viewers.set(player.id, opened);
        void opened.closed.then(() => this.#onClosed(player.id, opened));
        return true;
    }

    /** Asks the engine to close every window over this storage. */
    closeAll(): void {
        if (this.#isDisposed) return;
        for (const session of Array.from(this.viewers.values())) {
            try {
                session.close();
            } catch (error) {
                log({
                    level: "warn",
                    source: "surface",
                    message: `[ContainerUI] Could not close a virtual storage window: ${String(error)}`,
                    detail: error,
                });
            }
        }
    }

    /** Closes the windows, stops the watch and leaves the registry. Idempotent. */
    dispose(): void {
        if (this.#isDisposed) return;
        this.closeAll();
        this.#isDisposed = true;
        this.viewers.clear();
        this.#stopWatching();
        this.#onDispose?.();
        this.#remove(this);
    }

    /** The title for one open. */
    #titleFor(player: Player): string {
        const title = this.title;
        if (typeof title !== "function") return title ?? "Container";
        return title({ storage: this.storage, player, size: this.size, windowSize: this.windowSize });
    }

    /** The whole window tree, rendered or plain. */
    #windowTree(player: Player, close: () => void): Child {
        const render = this.render;
        if (!render) return h(PlainStorageWindow, { storage: this.storage, count: Math.min(this.windowSize, this.size) });
        const context: VirtualStorageContext = {
            storage: this.storage,
            player,
            size: this.size,
            windowSize: this.windowSize,
            close,
        };
        return h(render, context);
    }

    /** Starts the outside-change watch for the first open window. */
    #startWatching(): void {
        if (this.#isWatching) return;
        this.#isWatching = true;
        this.storage.onInvalidated(() => this.dispose());
        this.storage.startWatching();
    }

    /** Stops the outside-change watch once no window is left. */
    #stopWatching(): void {
        if (!this.#isWatching) return;
        this.#isWatching = false;
        this.storage.stopWatching();
    }

    /** Drops a closed viewer; the last one stops the watch and disposes the session. */
    #onClosed(playerId: string, session: VirtualContainerSession): void {
        if (this.#isDisposed) return;
        if (this.viewers.get(playerId) !== session) return;
        this.viewers.delete(playerId);
        if (this.viewers.size > 0) return;
        this.dispose();
    }
}
