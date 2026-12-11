/** How a refused virtual-container open reads to a developer, and the failure record it leaves. */

import type { VirtualContainerOpenErrorReason } from "./virtualTypes.js";

/** How an open error reads to a developer. */
const OPEN_HINTS: Readonly<Record<VirtualContainerOpenErrorReason, string>> = {
    ContainerScreenOpen: "a container screen is already open; close it and try again",
    PlayerDead: "the player is dead; try again after they respawn",
    PlayerNotReady: "the player is still loading; try again in a moment",
    PlayerSleeping: "the player is sleeping; try again after they wake",
    PlayerSpectating: "the player is in spectator mode",
    PreviousScreenClosing: "the previous screen is still closing; try again after it closes",
};

/** A refusal that ended the open sequence, and what it means. */
export interface VirtualOpenFailure {
    /** The engine's reason code, or `"Unknown"`. */
    readonly reason: string;
    /** A clear, actionable message. */
    readonly message: string;
}

/** The engine reason of a thrown open error, or `"Unknown"`. */
export const openErrorReasonOf = (error: unknown): string => {
    const reason = (error as { reason?: unknown } | null)?.reason;
    return typeof reason === "string" ? reason : "Unknown";
};

/** A clear message for a refused open. */
export const openFailureMessage = ({ playerName, reason, error }: { playerName: string; reason: string; error: unknown }): string => {
    const hint = OPEN_HINTS[reason as VirtualContainerOpenErrorReason];
    if (hint) return `[ContainerUI] Cannot open a virtual container for ${playerName}: ${hint} (${reason}).`;
    return `[ContainerUI] Cannot open a virtual container for ${playerName} (${reason}): ${String(error)}`;
};
