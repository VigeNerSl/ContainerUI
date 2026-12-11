/**
 * Virtual blocks whose second storage is an entity: one shared storage per block and one window per
 * viewer, drawn by the author or mirrored plainly.
 */

import { system, type BlockComponentRegistry, type Dimension, type Entity, type Player, type Vector3 } from "@minecraft/server";
import { log } from "../core/logging/logger.js";
import { onUninstall } from "../platform/lifecycle.js";
import { VIRTUAL_STORAGE_SIZE } from "../platform/constants.js";
import {
    findVirtualStorage,
    removeVirtualStorage,
    spawnVirtualStorage,
    VirtualEntityStorage,
} from "./virtualEntityStorage.js";
import {
    resolveWindowSize,
    VirtualStorageSession,
    type VirtualStorageOptions,
} from "./virtualStorageWindow.js";

/** What a block component hook receives, as far as a virtual block reads it. */
interface BlockHookEvent {
    block: { location: Vector3; typeId: string };
    dimension: Dimension;
    player?: Player;
    entitySource?: { typeId: string };
    blockDestructionSource?: { typeId: string };
}

/** A registered virtual block's presentation. */
interface VirtualBlockPresentation {
    readonly size: number;
    readonly windowSize: number;
    readonly title: VirtualStorageOptions["title"];
    readonly render: VirtualStorageOptions["render"];
}

/** What {@link registerVirtualEntityBlock} needs. */
export interface RegisterVirtualEntityBlockOptions extends VirtualStorageOptions {
    /** The startup event's block component registry. */
    registry: BlockComponentRegistry;
    /** The custom component name the block JSON lists. */
    componentName: string;
    /** Storage slots, 1 to {@link VIRTUAL_STORAGE_SIZE}. */
    size: number;
}

/** Open windows per virtual storage entity. */
const sessionsByEntityId = new Map<string, VirtualStorageSession>();

let isTeardownRegistered = false;

/** Disposes every session on uninstall; registered once. */
const registerTeardown = (): void => {
    if (isTeardownRegistered) return;
    isTeardownRegistered = true;
    onUninstall(() => {
        isTeardownRegistered = false;
        for (const session of Array.from(sessionsByEntityId.values())) session.dispose();
    });
};

/** A plain copy of an engine location, safe to keep past the event. */
const copyLocation = ({ x, y, z }: Vector3): Vector3 => {
    return { x, y, z };
};

/** Opens a window over an entity's shared storage. */
const openEntityWindow = ({
    registered,
    player,
    entity,
}: {
    registered: VirtualBlockPresentation;
    player: Player;
    entity: Entity;
}): boolean => {
    const entityId = entity.id;
    const existing = sessionsByEntityId.get(entityId);
    const session =
        existing ??
        new VirtualStorageSession({
            storage: VirtualEntityStorage.forEntity(entity),
            size: registered.size,
            windowSize: registered.windowSize,
            title: registered.title,
            render: registered.render,
            remove: (closed) => {
                if (sessionsByEntityId.get(entityId) === closed) sessionsByEntityId.delete(entityId);
            },
            onDispose: () => VirtualEntityStorage.evict(entityId),
        });
    if (!existing) {
        sessionsByEntityId.set(entityId, session);
        registerTeardown();
    }
    return session.open(player);
};

/** A placed block gets its storage entity, spawned outside the hook's read-only window. */
const onPlaced = (vigenersl: BlockHookEvent): void => {
    const { block, dimension } = vigenersl;
    const location = copyLocation(block.location);
    const blockTypeId = block.typeId;

    system.run(() => {
        const entity = spawnVirtualStorage({ dimension, location, blockTypeId });
        if (!entity) {
            log({
                level: "warn",
                source: "surface",
                message: `[ContainerUI] Could not create the storage of a virtual block at ${location.x},${location.y},${location.z}.`,
            });
        }
    });
};

/** A click opens the block's storage; a missing entity is only a warning, never replaced here. */
const onInteracted = (registered: VirtualBlockPresentation, vigenersl: BlockHookEvent): void => {
    const { block, dimension, player } = vigenersl;
    if (!player) return;

    const location = copyLocation(block.location);
    const entity = findVirtualStorage({ dimension, location });
    if (!entity) {
        log({
            level: "warn",
            source: "surface",
            message: `[ContainerUI] No virtual storage found for the block at ${location.x},${location.y},${location.z}; it may still be loading.`,
        });
        return;
    }
    openEntityWindow({ registered, player, entity });
};

/** A broken block closes its windows first, then drops its items once and removes the entity. */
const onBroken = (vigenersl: BlockHookEvent): void => {
    const { block, dimension } = vigenersl;
    const location = copyLocation(block.location);

    system.run(() => {
        const entity = findVirtualStorage({ dimension, location });
        if (!entity) return;
        sessionsByEntityId.get(entity.id)?.dispose();
        removeVirtualStorage({ entity, location });
    });
};

/**
 * Registers a block custom component whose second storage is an entity. Call inside
 * `system.beforeEvents.startup`; the block JSON must list the component.
 *
 * @param options The startup registry, the component name, storage size, window and presentation.
 * @throws {RangeError} For a size outside 1 to 126, a window outside 1 to 54, or a storage larger
 * than a plain window.
 * @example
 * system.beforeEvents.startup.subscribe((vigenersl) => {
 *     registerVirtualEntityBlock({
 *         registry: vigenersl.blockComponentRegistry,
 *         componentName: "containerui:vault_ui",
 *         size: 54,
 *         title: "§6Vault",
 *     });
 * });
 */
export const registerVirtualEntityBlock = ({
    registry,
    componentName,
    size,
    windowSize,
    title,
    render,
}: RegisterVirtualEntityBlockOptions): void => {
    if (!Number.isInteger(size) || size < 1 || size > VIRTUAL_STORAGE_SIZE) {
        throw new RangeError(
            `[ContainerUI] A virtual block storage holds 1 to ${VIRTUAL_STORAGE_SIZE} slots; ${size} is out of range.`,
        );
    }
    const resolvedWindowSize = resolveWindowSize(size, windowSize);
    if (!render && size > resolvedWindowSize) {
        throw new RangeError(
            `[ContainerUI] A ${size}-slot virtual storage needs a render function or a window of at least ${size} slots; the largest window holds 54.`,
        );
    }
    const registered: VirtualBlockPresentation = { size, windowSize: resolvedWindowSize, title, render };

    registry.registerCustomComponent(componentName, {
        onPlace: (vigenersl: BlockHookEvent) => onPlaced(vigenersl),
        onPlayerInteract: (vigenersl: BlockHookEvent) => onInteracted(registered, vigenersl),
        onBreak: (vigenersl: BlockHookEvent) => onBroken(vigenersl),
    });
};
