/*! ContainerUI | https://github.com/VigeNerSl/ContainerUI
 * SPDX-License-Identifier: MIT
 *
 * Copyright (c) 2026 vigenersl
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

/**
 * ContainerUI for the beta virtual-container backend: the whole library from one import, the
 * `VirtualFormData` builder included, plus the stable helpers that need no menu or storage entity.
 *
 * @example
 * import { VirtualFormData } from "./ContainerUI/VirtualFormData.js";
 *
 * new VirtualFormData(27)
 *     .title("Shop")
 *     .button(13, { typeId: "minecraft:diamond", name: "Buy" }, () => console.info("[shop] bought"))
 *     .open(player);
 *
 * @packageDocumentation
 */

export * from "./core/index.js";
export * from "./platform-virtual/index.js";

export {
    installHeldItem,
    openHeldStorage,
    registerHeldSource,
    shulkerBoxSource,
    enderChestSource,
    type VirtualHeldStorageOptions,
    type HeldItemOptions,
    type HeldKind,
    type HeldRelease,
    type HeldResume,
    type HeldOpenEvent,
    type HeldOpenOptions,
    type HeldReport,
    type HeldSource,
    type HeldWriteResult,
} from "./platform-virtual/heldStorage.js";

export { uninstallBedrockRuntime } from "./platform/lifecycle.js";
export { installCoreRuntime } from "./platform/coreRuntime.js";
export { ItemDatabase, type ItemDatabaseOptions } from "./platform/database/itemDatabase.js";
export { DatabaseStorage, type DatabaseStorageOptions } from "./platform/database/databaseStorage.js";
export { fromItemStack, toItemStack, toStorageStack, isRenderedItem, maxStackOf } from "./platform/items/itemConversion.js";
export {
    readShulkerContents,
    writeShulkerContents,
    sweepShulkerLeftovers,
    type ShulkerReadEvent,
    type ShulkerReadOptions,
    type ShulkerWriteResult,
} from "./platform/items/shulkerReader.js";
export { itemFromLootTable, type LootItemOptions } from "./platform/items/lootItems.js";
export { getItemGuardStats, setItemGuardLogger, type ItemGuardStats } from "./platform/items/itemGuard.js";
export {
    useScore,
    useDynamicProperty,
    type ScoreOptions,
    type DynamicPropertyOptions,
    type DynamicPropertyValue,
} from "./platform/world/worldHooks.js";
export { createWorldBackend, createEntityBackend } from "./platform/world/persistence.js";
export { PlayerInventoryStorage, PLAYER_INVENTORY_WATCH_INTERVAL_TICKS } from "./platform/storage/playerStorage.js";
export { PlayerEnderStorage } from "./platform/storage/enderStorage.js";
export { EntityInventoryStorage } from "./platform/storage/entityInventoryStorage.js";
export { inventoryContainerOf, enderContainerOf } from "./platform/storage/inventoryContainer.js";
export { createContainerWatcher, type ContainerWatcher } from "./platform/storage/containerWatch.js";
