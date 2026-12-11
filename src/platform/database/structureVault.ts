/**
 * The hidden storage point of an item database: a stack list becomes the inventory of a point-sized
 * entity, that entity is saved as a world structure, and `place` brings it back in the same tick.
 */

import {
    StructureSaveMode,
    system,
    world,
    type Container,
    type Entity,
    type ItemStack,
    type Vector3,
} from "@minecraft/server";
import { DATABASE_STORAGE_ENTITY_TYPE_ID, DATABASE_STORAGE_SIZE } from "../constants.js";
import { warn } from "./databaseLog.js";

/** Ticking area holding the storage point loaded. */
const AREA_ID = "vigenersl_database";
/** Store in the middle of chunk 0,0, so the ticking area covers one chunk. */
const STORAGE_X = 8;
const STORAGE_Z = 8;
/** Distance below the overworld ceiling where the storage point sits. */
const STORAGE_Y_OFFSET = 2;
/** Blocks around the storage point the ticking area covers. */
const AREA_RADIUS = 1;
/** Prefix of every structure id. */
const STRUCTURE_PREFIX = "vigenersl_db:";
/** World property holding this pack's own part of every structure id. */
const PACK_PROPERTY = "vigenersl_db_pack";

/** What {@link StructureVault.write} saves. */
export interface StructureVaultWrite {
    /** Name of the structure, unique within this pack. */
    structureId: string;
    /** The stacks by slot, gaps included. */
    items: readonly (ItemStack | undefined)[];
}

/** Dynamic properties are per pack, structures are not: a random id keeps two add-ons apart. */
const packId = (): string => {
    const saved = world.getDynamicProperty(PACK_PROPERTY);
    if (typeof saved === "string") return saved;
    const created = Math.random().toString(36).slice(2, 10);
    world.setDynamicProperty(PACK_PROPERTY, created);
    return created;
};

/** The storage point: just under the overworld ceiling. */
const storagePoint = (): Vector3 => {
    const dimension = world.getDimension("overworld");
    return { x: STORAGE_X, y: dimension.heightRange.max - STORAGE_Y_OFFSET, z: STORAGE_Z };
};

/** Where the storage entity stands: the centre of the storage block. */
const entityPointOf = (point: Vector3): Vector3 => {
    return { x: point.x + 0.5, y: point.y, z: point.z + 0.5 };
};

/** An entity's inventory container, when it can be used. */
const containerOf = (entity: Entity): Container | null => {
    try {
        const container = entity.getComponent("minecraft:inventory")?.container;
        return container?.isValid ? container : null;
    } catch (error) {
        warn(`database storage entity could not be read: ${String(error)}`);
        return null;
    }
};

/** The storage entities standing at the point. */
const storageEntities = (point: Vector3): Entity[] => {
    return world
        .getDimension("overworld")
        .getEntities({ type: DATABASE_STORAGE_ENTITY_TYPE_ID, location: point, maxDistance: 2 });
};

const removeEntity = (entity: Entity): void => {
    try {
        if (entity.isValid) entity.remove();
    } catch (error) {
        warn(`database storage entity could not be removed: ${String(error)}`);
    }
};

/**
 * The only place that knows the storage entity, the storage point and its structure. One instance
 * serves every item database: the point, its ticking area and its structures are shared.
 */
export class StructureVault {
    #readyPromise: Promise<boolean> | null = null;
    #isReady = false;
    /** Start of this pack's structure ids, known once the world is loaded. */
    #prefix = "";

    /** Whether {@link ready} finished and the storage point is usable. */
    get isReady(): boolean {
        return this.#isReady;
    }

    /**
     * Prepares the storage point once: waits for the world, creates the ticking area and removes
     * stray storage entities. Safe to call many times; a failed attempt can be retried.
     *
     * @returns Whether the vault is ready.
     */
    ready(): Promise<boolean> {
        if (this.#isReady) return Promise.resolve(true);
        this.#readyPromise ??= new Promise<boolean>((resolve) => {
            system.run(() => resolve(this.#initialize()));
        });
        return this.#readyPromise;
    }

    /**
     * Saves `items` into `structureId`, replacing any structure of that id.
     *
     * @param options The structure id and the stacks by slot.
     * @returns Whether the structure was written.
     */
    write(options: StructureVaultWrite): boolean {
        const { structureId, items } = options;
        if (!this.#isReady) {
            warn(`database is not ready; cannot write structure "${structureId}".`);
            return false;
        }
        if (items.length > DATABASE_STORAGE_SIZE) {
            warn(`database write to "${structureId}" has ${items.length} slots; at most ${DATABASE_STORAGE_SIZE} fit.`);
            return false;
        }
        let entity: Entity | null = null;
        try {
            const id = this.#prefix + structureId;
            const dimension = world.getDimension("overworld");
            const point = storagePoint();
            entity = dimension.spawnEntity(DATABASE_STORAGE_ENTITY_TYPE_ID, entityPointOf(point));
            const container = containerOf(entity);
            if (!container) {
                warn(`database storage entity for "${structureId}" has no inventory.`);
                return false;
            }
            items.forEach((item, slotIndex) => container.setItem(slotIndex, item));
            world.structureManager.delete(id);
            world.structureManager.createFromWorld(id, dimension, point, point, {
                includeBlocks: false,
                includeEntities: true,
                saveMode: StructureSaveMode.World,
            });
            return true;
        } catch (error) {
            warn(`database write to "${structureId}" failed: ${String(error)}`);
            return false;
        } finally {
            if (entity) removeEntity(entity);
        }
    }

    /**
     * Restores the stacks saved in `structureId`.
     *
     * @param structureId The world structure id.
     * @returns Every slot of the restored storage, or `null` when the structure is missing or no
     * entity came back.
     */
    read(structureId: string): (ItemStack | undefined)[] | null {
        if (!this.#isReady) {
            warn(`database is not ready; cannot read structure "${structureId}".`);
            return null;
        }
        let restored: Entity[] = [];
        try {
            const manager = world.structureManager;
            const id = this.#prefix + structureId;
            if (!manager.get(id)) return null;
            const dimension = world.getDimension("overworld");
            const point = storagePoint();
            manager.place(id, dimension, point, { includeBlocks: false, includeEntities: true });
            restored = storageEntities(point);
            const container = restored.map(containerOf).find(Boolean);
            if (!container) return null;
            return Array.from({ length: DATABASE_STORAGE_SIZE }, (_, slotIndex) => container.getItem(slotIndex));
        } catch (error) {
            warn(`database read of "${structureId}" failed: ${String(error)}`);
            return null;
        } finally {
            restored.forEach(removeEntity);
        }
    }

    /**
     * Removes a saved structure.
     *
     * @param structureId The world structure id.
     * @returns Whether a structure was removed.
     */
    remove(structureId: string): boolean {
        if (!this.#isReady) {
            warn(`database is not ready; cannot remove structure "${structureId}".`);
            return false;
        }
        try {
            return world.structureManager.delete(this.#prefix + structureId);
        } catch (error) {
            warn(`database remove of "${structureId}" failed: ${String(error)}`);
            return false;
        }
    }

    /** Creates the ticking area and clears leftovers, then marks the vault ready. */
    async #initialize(): Promise<boolean> {
        try {
            const dimension = world.getDimension("overworld");
            const point = storagePoint();
            const manager = world.tickingAreaManager;
            if (!manager.hasTickingArea(AREA_ID)) {
                await manager.createTickingArea(AREA_ID, {
                    dimension,
                    from: { x: point.x - AREA_RADIUS, y: point.y - AREA_RADIUS, z: point.z - AREA_RADIUS },
                    to: { x: point.x + AREA_RADIUS, y: point.y + AREA_RADIUS, z: point.z + AREA_RADIUS },
                });
            }
            storageEntities(point).forEach(removeEntity);
            this.#prefix = `${STRUCTURE_PREFIX}${packId()}.`;
            this.#isReady = true;
            return true;
        } catch (error) {
            warn(`database setup failed: ${String(error)}`);
            this.#readyPromise = null;
            return false;
        }
    }
}
