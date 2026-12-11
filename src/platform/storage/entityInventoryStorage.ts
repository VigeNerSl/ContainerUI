/** A storage over an entity's inventory: the entity is re-resolved by id, its container is the storage. */

import { world, type Container, type Entity } from "@minecraft/server";
import { ContainerStorage } from "./containerStorage.js";
import { inventoryContainerOf } from "./inventoryContainer.js";

/**
 * A live `SlotStorage` over an entity's inventory. The inventory itself is the persistence.
 * Subclasses pass the entity to the constructor and implement the hooks.
 */
export abstract class EntityInventoryStorage<TEntity extends Entity = Entity> extends ContainerStorage {
    readonly #entityId: string;
    #entity: TEntity | null;

    /**
     * @param entity The entity whose inventory is the storage.
     * @param defaultWatchIntervalTicks Ticks between watch passes when {@link startWatching} is given none.
     */
    protected constructor(entity: TEntity, defaultWatchIntervalTicks: number) {
        super(() => null, defaultWatchIntervalTicks);
        this.#entity = entity;
        this.#entityId = entity.id;
        this._setContainerResolver(() => this._container());
    }

    /** The entity's id. */
    get entityId(): string {
        return this.#entityId;
    }

    /** The entity, or `null` once it is gone; re-resolved by id after a reload. */
    protected _entity(): TEntity | null {
        if (this.#entity?.isValid) return this.#entity;
        this.#entity = (world.getEntity(this.#entityId) as TEntity | undefined) ?? null;
        return this.#entity?.isValid ? this.#entity : null;
    }

    /** The entity's container, or `null` when it cannot be read. */
    protected override _container(): Container | null {
        const entity = this._entity();
        return entity ? this._containerOf(entity) : null;
    }

    /**
     * Which of the entity's containers is the storage. Override it to store in another one, such as
     * a player's ender inventory.
     *
     * @param entity The entity, valid.
     * @returns The container, or `null` when it cannot be used.
     */
    protected _containerOf(entity: TEntity): Container | null {
        return inventoryContainerOf(entity);
    }
}
