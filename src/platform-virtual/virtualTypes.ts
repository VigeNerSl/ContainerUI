/**
 * Local declarations of the beta virtual-container API.
 *
 * The stable `@minecraft/server` 2.9.0 types this project builds against do not carry the
 * `VirtualContainer` API yet, so these small interfaces describe only what the backend reads. The
 * runtime object is the engine's own; nothing here allocates a container.
 */

import { world, type Container, type ItemStack, type Player } from "@minecraft/server";
import type { WorldSignal } from "../platform/lifecycle.js";

/** Why a virtual container screen closed. */
export type VirtualContainerCloseReason =
    | "PlayerClosed"
    | "PlayerDied"
    | "PlayerLeft"
    | "PlayerSpectating"
    | "ServerClosed"
    | "UserBusy";

/** Why an open request was refused. */
export type VirtualContainerOpenErrorReason =
    | "ContainerScreenOpen"
    | "PlayerDead"
    | "PlayerNotReady"
    | "PlayerSleeping"
    | "PlayerSpectating"
    | "PreviousScreenClosing";

/** The beta container: a `Container` the engine paints as a chest screen. */
export interface VirtualContainer extends Container {
    /** The heading shown on the screen. Fixed when the container is created. */
    readonly title: string;
    /** Shows the screen to `player`; throws `VirtualContainerOpenError` when it cannot. */
    open(player: Player): void;
    /** Asks the screen to close, for `player` or every viewer. Returns how many screens were asked. */
    close(player?: Player): number;
    /** The players with a screen open on this container. */
    getViewers(): Player[];
}

/** Creates virtual containers. */
export interface VirtualContainerManager {
    /** Creates an empty container of `size` slots with `title`. */
    create(options: { size: number; title: string }): VirtualContainer;
}

/** One slot change in a virtual container. */
export interface VirtualContainerItemChangeAfterEvent {
    readonly container: VirtualContainer;
    readonly player: Player;
    readonly slot: number;
    readonly beforeItemStack?: ItemStack;
    readonly itemStack?: ItemStack;
}

/** A virtual container screen closed. */
export interface VirtualContainerCloseAfterEvent {
    readonly container: VirtualContainer;
    readonly player: Player;
    readonly reason: VirtualContainerCloseReason;
    /** The contents at close. Index it: the engine's value has no iterator. */
    readonly items: ArrayLike<ItemStack | undefined>;
}

/** The engine's virtual-container events. */
export interface VirtualContainerAfterEvents {
    readonly virtualContainerItemChange: WorldSignal<VirtualContainerItemChangeAfterEvent>;
    readonly virtualContainerClose: WorldSignal<VirtualContainerCloseAfterEvent>;
}

/** The parts of `world` the backend reaches through a cast. */
interface VirtualContainerWorld {
    readonly virtualContainerManager?: VirtualContainerManager;
    readonly afterEvents?: Partial<VirtualContainerAfterEvents>;
}

const virtualWorld = (): VirtualContainerWorld => {
    return world as unknown as VirtualContainerWorld;
};

/**
 * The engine's container manager, or `null` when the beta API is not enabled.
 *
 * @returns The manager, or `null`.
 */
export const getVirtualContainerManager = (): VirtualContainerManager | null => {
    return virtualWorld().virtualContainerManager ?? null;
};

/**
 * The engine's virtual-container events, or `null` when the beta API is not enabled.
 *
 * @returns The events, or `null`.
 */
export const getVirtualContainerAfterEvents = (): VirtualContainerAfterEvents | null => {
    const events = virtualWorld().afterEvents;
    if (!events?.virtualContainerClose) return null;
    return events as VirtualContainerAfterEvents;
};
