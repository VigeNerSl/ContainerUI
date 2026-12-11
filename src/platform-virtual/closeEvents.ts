/**
 * The `virtualContainerClose` side of a virtual host: subscribing with the filters that tell this
 * surface's close from a neighbouring menu's, and returning what the close event left behind.
 */

import type { ItemStack } from "@minecraft/server";
import type { Dispose, HostInteraction, ItemView } from "../core/index.js";
import { fromItemStack, isRenderedItem } from "../platform/items/itemConversion.js";
import { takeOwnItemsOut } from "../platform/items/storageItems.js";
import { probeOfStack } from "../platform/scan/slotHandles.js";
import type { ExpectedSlots } from "../platform/scan/slotMatching.js";
import { settleUnscannedInputs } from "../platform/surface/closeSettlement.js";
import {
    getVirtualContainerAfterEvents,
    type VirtualContainerCloseAfterEvent,
    type VirtualContainerCloseReason,
} from "./virtualTypes.js";

/** What the close subscription reads from, and asks of, its host. */
export interface CloseSubscriptionCallbacks {
    /** The viewer's entity id. */
    readonly playerId: string;
    /** Whether the surface has closed. */
    readonly isClosed: () => boolean;
    /** Whether the engine ever showed the screen. */
    readonly hasOpenedScreen: () => boolean;
    /** Whether the player still views the container. */
    readonly isViewedBy: (playerId: string) => boolean;
    /** Whether the close is the client's loading screen rejecting a fresh open. */
    readonly shouldRetryBusy: (reason: VirtualContainerCloseReason) => boolean;
    /** Schedules another open after a `UserBusy` close. */
    readonly retryBusy: () => void;
    /** Finishes the close with the engine's reason and the items left in the container. */
    readonly finalize: (reason: VirtualContainerCloseReason, items: ArrayLike<ItemStack | undefined>) => void;
    /** Receives failures. */
    readonly reportError: (message: string) => void;
}

/**
 * Subscribes to the container's close event.
 *
 * @param callbacks The host state and actions the subscription needs.
 * @returns A function that unsubscribes, or `null` when the event is unavailable.
 */
export const subscribeVirtualClose = (callbacks: CloseSubscriptionCallbacks): Dispose | null => {
    const events = getVirtualContainerAfterEvents();
    const signal = events?.virtualContainerClose;
    if (!signal) {
        callbacks.reportError(
            "[ContainerUI] virtualContainerClose is unavailable: the pack must enable the @minecraft/server beta API.",
        );
        return null;
    }

    const handler = (vigenersl: VirtualContainerCloseAfterEvent): void => {
        const { player, reason, items } = vigenersl;
        try {
            // Before our screen is shown, a close for this player belongs to the previous menu.
            if (callbacks.isClosed() || !callbacks.hasOpenedScreen() || player.id !== callbacks.playerId) return;
            // The previous menu's close can arrive after our screen opened: while the player
            // still views our container, the event is not ours.
            if (callbacks.isViewedBy(player.id)) return;
            if (callbacks.shouldRetryBusy(reason)) {
                callbacks.retryBusy();
                return;
            }
            callbacks.finalize(reason, items);
        } catch (error) {
            callbacks.reportError(`Virtual container close handler threw: ${String(error)}`);
        }
    };

    try {
        signal.subscribe(handler);
        return () => signal.unsubscribe(handler);
    } catch (error) {
        callbacks.reportError(`Could not subscribe to virtualContainerClose: ${String(error)}`);
        return null;
    }
};

/**
 * Settles mirror edits the last scan never saw, from the close event's contents: the live container
 * may already be gone by the time the event arrives.
 */
export const settleCloseEventInputs = ({
    items,
    playerWritable,
    expected,
    emit,
}: {
    items: ArrayLike<ItemStack | undefined>;
    playerWritable: ReadonlySet<number>;
    expected: ExpectedSlots;
    emit: (interaction: HostInteraction) => void;
}): void => {
    settleUnscannedInputs({
        playerWritable,
        expected,
        probe: (index) => {
            const stack = items[index];
            return stack ? probeOfStack(stack) : null;
        },
        read: (index) => fromItemStack(items[index]),
        emit,
    });
};

/**
 * Returns what a close event left in the container: the player's items inside a storage button
 * copy, and any real item. Marked button copies themselves are not returned.
 */
export const returnCloseEventItems = ({
    items,
    skipSlots,
    returnItem,
    trace,
}: {
    items: ArrayLike<ItemStack | undefined>;
    skipSlots?: ReadonlySet<number> | undefined;
    returnItem: (item: ItemView) => string | null;
    trace: (message: string) => void;
}): void => {
    // `VirtualContainerCloseAfterEvent.items` is array-like but has no `Symbol.iterator` here,
    // so `for...of` throws; index access is safe.
    for (let index = 0; index < items.length; index++) {
        // A mirror copy's source keeps the real item: handing it back would duplicate it.
        if (skipSlots?.has(index)) continue;
        const stack = items[index];
        if (!stack) continue;
        // A menu copy may hold the player's own items, such as a bundle on a button.
        const loose = isRenderedItem(stack) ? takeOwnItemsOut(stack) : [stack];
        for (const item of loose) {
            const view = fromItemStack(item);
            if (!view) continue;
            const place = returnItem(view);
            trace(`close-returned item=${view.typeId} to=${place ?? "lost"}`);
        }
    }
};
