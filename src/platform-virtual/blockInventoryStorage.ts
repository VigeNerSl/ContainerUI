/** A block's own inventory as a `SlotStorage`, resolved by dimension, position and block type id. */

import { world, type Container } from "@minecraft/server";
import { ContainerStorage } from "../platform/storage/containerStorage.js";
import { blockContainerOf } from "../platform/storage/inventoryContainer.js";

/** A block position, stored flat: no native `Block` or `Vector3` is kept between ticks. */
export interface BlockInventoryLocation {
    readonly x: number;
    readonly y: number;
    readonly z: number;
}

/** What {@link BlockInventoryStorage} resolves. */
export interface BlockInventoryStorageOptions {
    readonly dimensionId: string;
    readonly location: BlockInventoryLocation;
    readonly blockTypeId: string;
    /** Ticks between outside-change checks. */
    readonly watchIntervalTicks: number;
}

/**
 * A block's inventory container as a live `SlotStorage`. The block is re-resolved from its
 * dimension, position and type on every read, so a broken or replaced block reads as gone.
 */
export class BlockInventoryStorage extends ContainerStorage {
    readonly #dimensionId: string;
    readonly #location: BlockInventoryLocation;
    readonly #blockTypeId: string;
    #onInvalidated: (() => void) | null = null;
    #isDisposed = false;

    constructor({ dimensionId, location, blockTypeId, watchIntervalTicks }: BlockInventoryStorageOptions) {
        super(() => null, watchIntervalTicks);
        this.#dimensionId = dimensionId;
        this.#location = { x: location.x, y: location.y, z: location.z };
        this.#blockTypeId = blockTypeId;
        this._setContainerResolver(() => this.#resolveContainer());
    }

    /** The block type this storage belongs to. */
    get blockTypeId(): string {
        return this.#blockTypeId;
    }

    /** Whether the block still exists, keeps its type and can be read. */
    isUsable(blockTypeId: string): boolean {
        if (this.#isDisposed) return false;
        return this.#blockTypeId === blockTypeId && this._container() !== null;
    }

    /** Called once when the block is gone or changed. */
    onInvalidated(handler: () => void): void {
        this.#onInvalidated = handler;
    }

    /** Stops the watch for good. Idempotent. */
    dispose(): void {
        if (this.#isDisposed) return;
        this.#isDisposed = true;
        this._dispose();
    }

    protected override _containerGone(index: number): Error {
        const { x, y, z } = this.#location;
        return new Error(
            `[ContainerUI] The block at ${x},${y},${z} is gone; cannot write inventory slot ${index}.`,
        );
    }

    protected override _onInvalid(): void {
        if (this.#isDisposed) return;
        const handler = this.#onInvalidated;
        this.#onInvalidated = null;
        handler?.();
    }

    /** The live block's container, or `null` when the block is gone, changed or unreadable. */
    #resolveContainer(): Container | null {
        try {
            const block = world.getDimension(this.#dimensionId).getBlock(this.#location);
            if (!block?.isValid || block.typeId !== this.#blockTypeId) return null;
            return blockContainerOf(block);
        } catch {
            return null;
        }
    }
}
