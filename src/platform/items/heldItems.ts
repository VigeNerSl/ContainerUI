/** Items that open a storage by click while a player sneaks with one in hand. */

import { createHeldItemRegistry, type HeldItemOptions } from "./heldItemTrigger.js";
import { assertClickWaitTicks } from "../surface/clickWait.js";
import { heldSessionFor, startHeldSession } from "./heldStorage.js";

export type { HeldItemOptions } from "./heldItemTrigger.js";

/** The items registered for the entity backend: each open shows an entity in the owner's head. */
const registry = createHeldItemRegistry({
    isBusy: (playerId) => heldSessionFor(playerId) !== undefined,
    open: ({ player, source, options }) => {
        void startHeldSession({ player, source, options });
    },
});

/**
 * Registers an item that opens a storage by click on the entity backend.
 *
 * @internal `installHeldItem` is the public way in.
 * @throws {RangeError} For a `clickWaitTicks` that is not a positive whole number.
 */
export const addHeldItem = (options: HeldItemOptions): void => {
    // Checked now: the wait is made only when a player sneaks, where a throw reaches nobody.
    if (options.clickWaitTicks !== undefined) assertClickWaitTicks(options.clickWaitTicks);
    registry.add(options);
};
