/**
 * The `UserBusy` reopen: a close the client sends while finishing its loading screen is not final,
 * so the same container is shown again shortly. Retries spend out into a real close.
 */

import { system } from "@minecraft/server";
import type { SpawnOutcome } from "../platform/surface/mountSequence.js";
import type { VirtualOpenFailure } from "./openErrors.js";
import type { VirtualContainerCloseReason } from "./virtualTypes.js";

/** A `UserBusy` close this soon after a successful open is the client finishing its loading screen. */
const BUSY_RETRY_WINDOW_TICKS = 20;

/** Ticks to let the client settle before showing the same container again. */
const BUSY_RETRY_DELAY_TICKS = 10;

/** How many times an opening `UserBusy` close is retried before it becomes final. */
const BUSY_MAX_RETRIES = 10;

/** What the retry controller reads from, and asks of, its host. */
export interface BusyRetryCallbacks {
    /** Whether the surface has closed. */
    readonly isClosed: () => boolean;
    /** Whether the engine ever showed the screen. */
    readonly hasOpenedScreen: () => boolean;
    /** Whether a close is already in progress. */
    readonly isClosing: () => boolean;
    /** Whether the player has touched a slot since the screen opened. */
    readonly hasInteracted: () => boolean;
    /** The tick of the last successful open. */
    readonly openedAtTick: () => number;
    /** Whether the viewer still exists. */
    readonly hasPlayer: () => boolean;
    /** Asks the engine to show the screen. */
    readonly openScreen: () => SpawnOutcome;
    /** The refusal that ended the last open attempt, if one did. */
    readonly openFailure: () => VirtualOpenFailure | null;
    /** Why the last open attempt was deferred, if it was. */
    readonly deferredMessage: () => string | null;
    /** Stops scanning the now-empty container. */
    readonly stopScanner: () => void;
    /** Starts scanning again once the screen is back. */
    readonly startScanner: () => void;
    /** Repaints every slot before the scan sees the engine's emptied container. */
    readonly restoreSlots: () => void;
    /** Finishes the close as a `UserBusy` timeout. */
    readonly finalizeBusy: () => void;
    /** Receives interaction-tracking records. */
    readonly trace: (message: string) => void;
    /** Receives failures. */
    readonly reportError: (message: string) => void;
}

/** Retries an opening `UserBusy` close, then finishes the close once retries are spent. */
export class BusyRetry {
    readonly #callbacks: BusyRetryCallbacks;
    #retries = 0;
    #runId: number | null = null;

    /**
     * @param callbacks The host state and actions the retry needs.
     */
    constructor(callbacks: BusyRetryCallbacks) {
        this.#callbacks = callbacks;
    }

    /**
     * Whether a close is the client's loading screen rejecting a fresh open. Such a close is not
     * final: the session and app stay up, and the same container is shown again shortly.
     */
    shouldRetry(reason: VirtualContainerCloseReason): boolean {
        return (
            reason === "UserBusy" &&
            this.#callbacks.hasOpenedScreen() &&
            !this.#callbacks.isClosing() &&
            !this.#callbacks.hasInteracted() &&
            this.#retries < BUSY_MAX_RETRIES &&
            system.currentTick - this.#callbacks.openedAtTick() <= BUSY_RETRY_WINDOW_TICKS
        );
    }

    /** Keeps the session, stops scanning the now-empty container, and schedules another open. */
    retry(): void {
        this.#retries++;
        // The engine empties the container: the scanner would read the empty slots as the player
        // taking every button.
        this.#callbacks.stopScanner();
        this.#callbacks.trace(`virtual-open-busy retry=${this.#retries} delay=${BUSY_RETRY_DELAY_TICKS}`);
        this.#schedule();
    }

    /** Cancels a scheduled reopen. */
    cancel(): void {
        if (this.#runId === null) return;
        system.clearRun(this.#runId);
        this.#runId = null;
    }

    #schedule(): void {
        this.cancel();
        this.#runId = system.runTimeout(() => {
            this.#runId = null;
            this.#reopen();
        }, BUSY_RETRY_DELAY_TICKS);
    }

    /** Shows the same container again, or finishes the close once retries are spent. */
    #reopen(): void {
        if (this.#callbacks.isClosed() || this.#callbacks.isClosing()) return;

        if (!this.#callbacks.hasPlayer()) {
            this.#callbacks.finalizeBusy();
            return;
        }

        const outcome = this.#callbacks.openScreen();
        if (outcome === "spawned") {
            this.#callbacks.restoreSlots();
            this.#callbacks.startScanner();
            return;
        }

        if (this.#isTransientOpen(outcome) && this.#retries < BUSY_MAX_RETRIES) {
            this.#retries++;
            this.#schedule();
            return;
        }

        const message = outcome === "deferred" ? this.#callbacks.deferredMessage() : this.#callbacks.openFailure()?.message;
        if (message) this.#callbacks.reportError(message);
        this.#callbacks.finalizeBusy();
    }

    /** Whether a refused reopen is the client still settling, not a final refusal. */
    #isTransientOpen(outcome: SpawnOutcome): boolean {
        if (outcome === "deferred") return true;
        return outcome === "failed" && this.#callbacks.openFailure()?.reason === "ContainerScreenOpen";
    }
}
