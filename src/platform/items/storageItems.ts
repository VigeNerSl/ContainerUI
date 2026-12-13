/** Storage items, such as bundles: their container, and the player's own items in a menu's copy of one. */

import type { Container, ItemInventoryComponent, ItemStack } from "@minecraft/server";
import { INVENTORY_COMPONENT_ID } from "../constants.js";
import { signatureOf } from "./heldCompare.js";
import { isRenderedItem } from "./itemMarker.js";
import { isShulkerBox } from "./shulkerLeftovers.js";

/** Every bundle type: undyed, and one per dye colour. */
const BUNDLE_PATTERN = /^minecraft:(?:(?:white|orange|magenta|light_blue|yellow|lime|pink|gray|light_gray|cyan|purple|blue|brown|green|red|black)_)?bundle$/;

/** Whether the item type stores items inside the item itself, such as a bundle or a shulker box. */
export const isStorageItemType = (typeId: string): boolean => isShulkerBox(typeId) || BUNDLE_PATTERN.test(typeId);

/**
 * The container of a storage item, such as a bundle.
 *
 * @param stack Any stack.
 * @returns The container, or `undefined` for an item that stores nothing or cannot be read.
 */
export const storageContainerOf = (stack: ItemStack): Container | undefined => {
    try {
        // Items share the component id with entities and blocks.
        return (stack.getComponent(INVENTORY_COMPONENT_ID) as ItemInventoryComponent | undefined)?.container;
    } catch {
        return undefined;
    }
};

/**
 * Whether an item carries contents a slot probe cannot see: a bundle, a shulker box, or any item with
 * its own inventory. Such an item must be read again rather than trusted from a cache.
 *
 * @param stack Any stack.
 * @returns Whether its contents change without the type, amount, name or a view showing it.
 */
export const carriesContents = (stack: ItemStack): boolean => isStorageItemType(stack.typeId) || storageContainerOf(stack) !== undefined;

/**
 * A fingerprint of what a storage item holds, nested. Two reads of one item come back as different
 * `ItemStack` objects even when nothing inside changed; this tells the two cases apart.
 *
 * @param stack A storage item.
 * @returns What it holds, or `null` when the item exposes no readable container: such a view must
 * not be reused, as its contents cannot be compared.
 */
export const contentsFingerprintOf = (stack: ItemStack): string | null => {
    const container = storageContainerOf(stack);
    if (!container) return null;
    try {
        return Array.from({ length: container.size }, (_unused, index) => {
            const stored = container.getItem(index);
            if (!stored) return "";
            return `${stored.typeId}\u0000${stored.amount}\u0000${signatureOf(stored) ?? stored.nameTag ?? ""}`;
        }).join("\u0001");
    } catch {
        return null;
    }
};

/**
 * Takes the player's own items out of a storage item a menu wrote, and out of the storage items in
 * it. A player can put an item in a bundle on a button without changing anything the scan reads, and
 * the item must not go down with the button.
 *
 * @param stack A storage item. It is changed in place: write it back, or destroy it, afterwards.
 * @returns The items taken out, unmarked; empty for an item that stores nothing.
 */
export const takeOwnItemsOut = (stack: ItemStack): ItemStack[] => {
    const container = storageContainerOf(stack);
    const taken: ItemStack[] = [];
    try {
        if (!container || container.emptySlotsCount === container.size) return taken;
        for (let index = 0; index < container.size; index++) {
            const stored = container.getItem(index);
            if (!stored) continue;
            if (!isRenderedItem(stored)) {
                container.setItem(index, undefined);
                taken.push(stored);
                continue;
            }
            const inner = takeOwnItemsOut(stored);
            if (inner.length === 0) continue;
            // Reads hand out copies: the emptied storage item goes back in.
            container.setItem(index, stored);
            taken.push(...inner);
        }
    } catch {
        // The stack went mid-read; what was taken out so far is the player's.
    }
    return taken;
};

/**
 * Puts the player's own items, taken out of a removed copy, into a container. The copy's slot has
 * just been freed, so the first always fits.
 *
 * @param container Where they go, or `null` when there is nowhere.
 * @param own The items.
 * @returns What did not fit or could not be added.
 */
export const addOwnItems = (container: Container | null, own: readonly ItemStack[]): ItemStack[] => {
    return own.flatMap((stack) => {
        try {
            const left = container ? container.addItem(stack) : stack;
            return left ? [left] : [];
        } catch {
            return [stack];
        }
    });
};

/**
 * A cheap fingerprint of what a storage item holds: its empty slots and its weight. Taking an item
 * out or putting one in changes it; swapping one item for another of the same weight does not, so
 * whatever destroys a storage copy takes the player's items out by their marker, not by this.
 *
 * @param stack A storage item.
 * @returns The fingerprint; empty for an item that stores nothing.
 */
export const storageFingerprintOf = (stack: ItemStack): string => {
    const container = storageContainerOf(stack);
    try {
        return container ? `${container.emptySlotsCount}/${container.weight}` : "";
    } catch {
        return "";
    }
};
