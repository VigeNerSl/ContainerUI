/**
 * Block inventories shown as virtual windows. The block's own persistent inventory stays the stored
 * truth; one shared storage per block position serves every viewer, so a copy can never appear.
 */

import type { Block, BlockComponentRegistry, Player } from "@minecraft/server";
import { log } from "../core/logging/logger.js";
import { installCoreRuntime } from "../platform/coreRuntime.js";
import { onUninstall } from "../platform/lifecycle.js";
import { blockContainerOf } from "../platform/storage/inventoryContainer.js";
import { BlockInventoryStorage, type BlockInventoryLocation } from "./blockInventoryStorage.js";
import {
    assertWindowSize,
    resolveWindowSize,
    VirtualStorageSession,
    type VirtualStorageOptions,
} from "./virtualStorageWindow.js";

/** How a block inventory screen presents itself. */
export type VirtualBlockOptions = VirtualStorageOptions;

/** A block position, stored flat: no native `Block` or `Vector3` is kept between ticks. */
type BlockLocation = BlockInventoryLocation;

/** The window and storage living at one block position. */
interface BlockWindow {
    readonly session: VirtualStorageSession;
    readonly storage: BlockInventoryStorage;
}

/** One window session per block position, shared by everyone who opens it. */
const sessions = new Map<string, BlockWindow>();

let isTeardownRegistered = false;

/** Closes and disposes every window on uninstall; registered once. */
const registerTeardown = (): void => {
    if (isTeardownRegistered) return;
    isTeardownRegistered = true;
    onUninstall(() => {
        isTeardownRegistered = false;
        for (const { session } of Array.from(sessions.values())) session.dispose();
    });
};

/** A tick interval of one, so an outside change reaches the window at once. */
const WATCH_INTERVAL_TICKS = 1;

/** Names a position: dimension id and block coordinates. */
const sessionKeyFor = (dimensionId: string, location: BlockLocation): string => {
    return `${dimensionId}:${location.x},${location.y},${location.z}`;
};

/** Removes a disposed window from the registry. */
const removeWindow = (key: string, session: VirtualStorageSession): void => {
    if (sessions.get(key)?.session === session) sessions.delete(key);
};

/** Creates the window and storage for a block that has none yet. */
const createWindow = ({
    key,
    dimensionId,
    location,
    blockTypeId,
    size,
    options,
}: {
    key: string;
    dimensionId: string;
    location: BlockLocation;
    blockTypeId: string;
    size: number;
    options: VirtualBlockOptions;
}): BlockWindow | null => {
    let windowSize: number;
    try {
        windowSize = resolveWindowSize(size, options.windowSize);
    } catch (error) {
        log({
            level: "error",
            source: "surface",
            message: `[ContainerUI] Could not size a block inventory window: ${String(error)}`,
            detail: error,
        });
        return null;
    }
    if (!options.render && size > windowSize) {
        log({
            level: "error",
            source: "surface",
            message: `[ContainerUI] Block inventory "${blockTypeId}" holds ${size} slots but its ${windowSize}-slot window has no render; give it a render function or a larger windowSize.`,
        });
        return null;
    }

    const storage = new BlockInventoryStorage({
        dimensionId,
        location,
        blockTypeId,
        watchIntervalTicks: WATCH_INTERVAL_TICKS,
    });
    const session = new VirtualStorageSession({
        storage,
        size,
        windowSize,
        title: options.title,
        render: options.render,
        remove: (closed) => removeWindow(key, closed),
        onDispose: () => storage.dispose(),
    });
    return { session, storage };
};

/**
 * Opens the block's inventory for the player. The same storage serves every viewer at one position,
 * so two players can never duplicate items.
 *
 * @param player The viewer.
 * @param block The clicked block, carrying its persistent inventory.
 * @param options Window size, title and render override.
 * @returns `false` when the block has no inventory, a plain window is too small, or the screen is refused.
 */
export const openVirtualBlock = (player: Player, block: Block, options: VirtualBlockOptions = {}): boolean => {
    installCoreRuntime();

    const dimensionId = block.dimension.id;
    const blockTypeId = block.typeId;
    const location: BlockLocation = { x: block.location.x, y: block.location.y, z: block.location.z };
    const key = sessionKeyFor(dimensionId, location);

    const existing = sessions.get(key);
    let window = existing && existing.storage.isUsable(blockTypeId) ? existing : null;
    if (existing && existing !== window) {
        // The block changed or went away behind the open window: nobody there should keep it.
        existing.session.closeAll();
        existing.session.dispose();
    }

    if (!window) {
        const container = blockContainerOf(block);
        if (!container) return false;

        window = createWindow({ key, dimensionId, location, blockTypeId, size: container.size, options });
        if (!window) return false;
        sessions.set(key, window);
        registerTeardown();
    }

    return window.session.open(player);
};

/** What {@link registerVirtualBlock} needs. */
export interface RegisterVirtualBlockOptions extends VirtualStorageOptions {
    /** The startup event's block component registry. */
    registry: BlockComponentRegistry;
    /** The custom component name the block JSON lists. */
    componentName: string;
}

/**
 * Registers a block custom component so a click opens the block's inventory. Call inside
 * `system.beforeEvents.startup`; the block JSON must list the component.
 *
 * @param options The startup registry, the component name and the window's presentation.
 * @throws {RangeError} For a window size outside 1 to 54.
 * @example
 * system.beforeEvents.startup.subscribe((vigenersl) => {
 *     registerVirtualBlock({
 *         registry: vigenersl.blockComponentRegistry,
 *         componentName: "containerui:crate_ui",
 *         title: "§6Crate",
 *     });
 * });
 */
export const registerVirtualBlock = ({
    registry,
    componentName,
    windowSize,
    title,
    render,
}: RegisterVirtualBlockOptions): void => {
    if (windowSize !== undefined) assertWindowSize(windowSize);

    registry.registerCustomComponent(componentName, {
        onPlayerInteract: (vigenersl) => {
            const { player, block } = vigenersl;
            if (!player) return;
            openVirtualBlock(player, block, { windowSize, title, render });
        },
    });
};
