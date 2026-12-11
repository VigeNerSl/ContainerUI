/**
 * Tells a surface that its viewer grabbed or released an item on the cursor. The events exist only
 * on newer engines; without them the scan reclaims rendered copies on its next pass instead.
 */

import { world, type ItemStack, type Player } from "@minecraft/server";
import type { Dispose } from "../../core/index.js";
import type { WorldSignal } from "../lifecycle.js";

/** The payload of `playerCursorItemGrab` and `playerCursorItemRelease`. */
interface PlayerCursorItemEvent {
    player: Player;
    item: ItemStack;
}

/** The after-events this module uses, all optional on older engines. */
interface CursorAfterEvents {
    playerCursorItemGrab?: WorldSignal<PlayerCursorItemEvent>;
    playerCursorItemRelease?: WorldSignal<PlayerCursorItemEvent>;
}

/** Listeners by player id, served by one world subscription while any is held. */
const listenersByPlayerId = new Map<string, Set<(item: ItemStack) => void>>();

/** Removes the world subscriptions, or `null` while none are held. */
let unsubscribeWorld: Dispose | null = null;

const notify = (vigenersl: PlayerCursorItemEvent): void => {
    const { player, item } = vigenersl;
    const listeners = listenersByPlayerId.get(player.id);
    if (!listeners) return;
    for (const listener of listeners) listener(item);
};

/** Subscribes to the world events once; reports whether the engine has either. */
const ensureSubscribed = (): boolean => {
    if (unsubscribeWorld) return true;

    const events = world.afterEvents as unknown as CursorAfterEvents;
    const signals = [events.playerCursorItemGrab, events.playerCursorItemRelease].filter(
        (signal): signal is WorldSignal<PlayerCursorItemEvent> => signal !== undefined,
    );
    if (signals.length === 0) return false;

    for (const signal of signals) signal.subscribe(notify);
    unsubscribeWorld = () => {
        for (const signal of signals) signal.unsubscribe(notify);
        unsubscribeWorld = null;
    };
    return true;
};

/**
 * Calls `listener` whenever a player grabs or releases an item on the cursor.
 *
 * @param playerId The player.
 * @param listener Called with the item moved on or off the cursor.
 * @returns Unsubscribes, or `undefined` when the engine has neither event.
 */
export const onPlayerCursorItem = (playerId: string, listener: (item: ItemStack) => void): Dispose | undefined => {
    if (!ensureSubscribed()) return undefined;

    let listeners = listenersByPlayerId.get(playerId);
    if (!listeners) {
        listeners = new Set();
        listenersByPlayerId.set(playerId, listeners);
    }
    listeners.add(listener);

    return () => {
        const current = listenersByPlayerId.get(playerId);
        if (!current) return;
        current.delete(listener);
        if (current.size > 0) return;
        listenersByPlayerId.delete(playerId);
        if (listenersByPlayerId.size > 0) return;
        unsubscribeWorld?.();
    };
};
