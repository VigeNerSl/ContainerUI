/**
 * A virtual block's second storage: a point-sized storage entity, so one block can keep up to
 * 126 slots instead of the 54 a block's own inventory accepts.
 */

import type { Dimension, Entity, Vector3 } from "@minecraft/server";
import {
    BLOCK_KEY_PROPERTY,
    BLOCK_TYPE_PROPERTY,
    STORAGE_LOOKUP_DISTANCE,
    STORAGE_WATCH_INTERVAL_TICKS,
    VIRTUAL_STORAGE_ENTITY_TYPE_ID,
} from "../platform/constants.js";
import { blockKeyOf } from "../platform/block/blockKeys.js";
import { onUninstall } from "../platform/lifecycle.js";
import { inventoryContainerOf } from "../platform/storage/inventoryContainer.js";
import { EntityInventoryStorage } from "../platform/storage/entityInventoryStorage.js";

/** The storage of each virtual storage entity, so every viewer shares one version signal. */
const storageByEntityId = new Map<string, VirtualEntityStorage>();

let isEvictHookInstalled = false;

/** Evicts every virtual storage on uninstall. Registered once per installation. */
const installEvictHook = (): void => {
    if (isEvictHookInstalled) return;
    isEvictHookInstalled = true;
    onUninstall(() => {
        isEvictHookInstalled = false;
        for (const entityId of Array.from(storageByEntityId.keys())) VirtualEntityStorage.evict(entityId);
    });
};

/** A point inside the block, where its storage entity stands. */
const centreOf = (location: Vector3): Vector3 => {
    return { x: location.x + 0.5, y: location.y, z: location.z + 0.5 };
};

/** A virtual storage entity's inventory as a live `SlotStorage`. */
export class VirtualEntityStorage extends EntityInventoryStorage {
    #onInvalidated: (() => void) | null = null;

    private constructor(entity: Entity) {
        super(entity, STORAGE_WATCH_INTERVAL_TICKS);
    }

    /**
     * The shared storage for an entity, created on first use.
     *
     * @param entity The virtual storage entity.
     * @returns The storage every viewer of that entity shares.
     */
    static forEntity(entity: Entity): VirtualEntityStorage {
        const existing = storageByEntityId.get(entity.id);
        if (existing) return existing;
        installEvictHook();
        const created = new VirtualEntityStorage(entity);
        storageByEntityId.set(entity.id, created);
        return created;
    }

    /** Drops an entity's storage. */
    static evict(entityId: string): void {
        storageByEntityId.get(entityId)?._dispose();
        storageByEntityId.delete(entityId);
    }

    /** The entity, or `null` once it is gone. */
    get entity(): Entity | null {
        return this._entity();
    }

    /** Called once when a watch pass finds the entity gone. */
    onInvalidated(handler: () => void): void {
        this.#onInvalidated = handler;
    }

    protected override _containerGone(index: number): Error {
        return new Error(`[ContainerUI] Virtual storage entity ${this.entityId} is gone; cannot write slot ${index}.`);
    }

    protected override _onInvalid(): void {
        const handler = this.#onInvalidated;
        this.#onInvalidated = null;
        try {
            handler?.();
        } finally {
            // The entity is gone: nothing may find this storage again by its id.
            VirtualEntityStorage.evict(this.entityId);
        }
    }
}

/**
 * Finds a block's virtual storage entity by its block key.
 *
 * @param options The block's dimension and position.
 * @returns The entity, or `null` when it is not loaded, it is gone, or the read failed.
 */
export const findVirtualStorage = ({ dimension, location }: { dimension: Dimension; location: Vector3 }): Entity | null => {
    const blockKey = blockKeyOf(dimension.id, location);
    try {
        const candidates = dimension.getEntities({
            type: VIRTUAL_STORAGE_ENTITY_TYPE_ID,
            location: centreOf(location),
            maxDistance: STORAGE_LOOKUP_DISTANCE,
        });
        return candidates.find((entity) => entity.getDynamicProperty(BLOCK_KEY_PROPERTY) === blockKey) ?? null;
    } catch {
        return null;
    }
};

/**
 * Creates a block's virtual storage entity, or returns the one already bound to its key.
 *
 * @param options The block's dimension, position and type.
 * @returns The entity to use, or `null` when it could not be spawned.
 */
export const spawnVirtualStorage = ({
    dimension,
    location,
    blockTypeId,
}: {
    dimension: Dimension;
    location: Vector3;
    blockTypeId: string;
}): Entity | null => {
    const existing = findVirtualStorage({ dimension, location });
    if (existing) return existing;

    try {
        const entity = dimension.spawnEntity(VIRTUAL_STORAGE_ENTITY_TYPE_ID, centreOf(location));
        entity.setDynamicProperty(BLOCK_KEY_PROPERTY, blockKeyOf(dimension.id, location));
        entity.setDynamicProperty(BLOCK_TYPE_PROPERTY, blockTypeId);
        return entity;
    } catch {
        return null;
    }
};

/**
 * Drops a virtual storage entity's stacks at its block, clears them and removes the entity. A
 * second call finds nothing to drop, so a hook that runs twice still drops each stack once.
 *
 * @param options The entity and the block's position.
 * @returns How many stacks were dropped.
 */
export const removeVirtualStorage = ({ entity, location }: { entity: Entity; location: Vector3 }): number => {
    const dropAt = { x: location.x + 0.5, y: location.y + 0.5, z: location.z + 0.5 };
    VirtualEntityStorage.evict(entity.id);

    let dropped = 0;
    try {
        const container = inventoryContainerOf(entity);
        if (container) {
            for (let index = 0; index < container.size; index++) {
                const stack = container.getItem(index);
                if (!stack) continue;
                try {
                    entity.dimension.spawnItem(stack, dropAt);
                    container.setItem(index, undefined);
                    dropped++;
                } catch {
                    // One stack that cannot drop does not stop the rest.
                }
            }
        }
        if (entity.isValid) entity.remove();
    } catch {
        // The entity is already gone.
    }
    return dropped;
};
