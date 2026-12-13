/** Items that open a storage by click while a player sneaks with one in hand. */

import { ButtonState, InputButton, system, world, type ItemStack, type Player, type PlayerButtonInputAfterEvent } from "@minecraft/server";
import { log } from "../../core/logging/logger.js";
import { onReinstall, onUninstall } from "../lifecycle.js";
import { inventoryContainerOf } from "../storage/inventoryContainer.js";
import { playerById } from "../world/entities.js";
import type { HeldOpenOptions, HeldSource } from "./heldStorage.js";

/** An item that opens a storage by click, and how. */
export interface HeldItemOptions extends Omit<HeldOpenOptions, "whileSneaking"> {
    /** Whether an item in the player's hand opens a storage for them. Called when they start sneaking. */
    matches: (item: ItemStack, player: Player) => boolean;
    /** The source of the storage for this open: one source serves one open, so make a new one here. */
    source: (player: Player, item: ItemStack) => HeldSource;
}

/** What a registered item asks of the opener it belongs to. */
export interface HeldItemOpenRequest {
    readonly player: Player;
    readonly source: HeldSource;
    readonly options: HeldOpenOptions;
}

/** A list of items and the open each starts. */
export interface HeldItemRegistry {
    /** Registers an item. The first registered that matches opens. */
    add(options: HeldItemOptions): void;
}

/** Whether a rule matches, a rule that throws counting as no. */
const isMatch = ({ rule, item, player }: { rule: HeldItemOptions; item: ItemStack; player: Player }): boolean => {
    try {
        return rule.matches(item, player);
    } catch {
        return false;
    }
};

/**
 * Creates a registry of items that open a storage by click. Each backend keeps its own list and its
 * own opener, so the entity and virtual entries never share sessions.
 *
 * @param options `isBusy`: whether the player already has a storage open; `open`: starts the open.
 * @returns The registry.
 */
export const createHeldItemRegistry = ({
    isBusy,
    open,
}: {
    isBusy: (playerId: string) => boolean;
    open: (request: HeldItemOpenRequest) => void;
}): HeldItemRegistry => {
    const items: HeldItemOptions[] = [];
    let isListening = false;

    /**
     * A player starting to sneak with a registered item in hand opens it. The sneak shows on the next
     * tick: on a touch screen the button counts as pressed for one tick only, so `isSneaking` decides.
     */
    const onSneakPressed = (vigenersl: PlayerButtonInputAfterEvent): void => {
        const { button, newButtonState, player } = vigenersl;
        if (button !== InputButton.Sneak || newButtonState !== ButtonState.Pressed) return;
        const playerId = player.id;
        system.runTimeout(() => {
            const owner = playerById(playerId);
            if (!owner?.isSneaking || isBusy(playerId)) return;
            const held = inventoryContainerOf(owner)?.getItem(owner.selectedSlotIndex);
            const rule = held ? items.find((rule) => isMatch({ rule, item: held, player: owner })) : undefined;
            if (!held || !rule) return;
            const { title, clickWaitTicks, onEvent } = rule;
            let source: HeldSource;
            try {
                source = rule.source(owner, held);
            } catch (error) {
                log({ level: "warn", source: "storage", message: `held-source-failed error=${String(error)}` });
                return;
            }
            open({ player: owner, source, options: { title, clickWaitTicks, onEvent, whileSneaking: true } });
        }, 1);
    };

    /** Listens to sneak presses alone, once an item is registered, until uninstall. */
    const listen = (): void => {
        if (isListening || items.length === 0) return;
        isListening = true;
        // [Source: InputEventOptions.md] The engine filters the presses, so other buttons never reach the script.
        world.afterEvents.playerButtonInput.subscribe(onSneakPressed, { buttons: [InputButton.Sneak], state: ButtonState.Pressed });
        onUninstall(() => {
            world.afterEvents.playerButtonInput.unsubscribe(onSneakPressed);
            isListening = false;
        });
    };

    return {
        add(options) {
            const isFirst = items.length === 0;
            items.push(options);
            listen();
            if (isFirst) onReinstall(listen);
        },
    };
};
