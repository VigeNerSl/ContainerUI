/**
 * The host adapter over a `VirtualContainer`: an engine-painted chest screen whose contents the
 * script owns. Buttons and display slots work as on the entity surface; storage mirrors are the
 * only player-owned inputs, since their source keeps the real item across a reload.
 */

import { system, type Container, type ItemStack, type Player } from "@minecraft/server";
import type { CloseReason, Dispose, HostAdapter, HostInteraction, ItemView } from "../core/index.js";
import { log } from "../core/logging/logger.js";
import { IDLE_SCAN_INTERVAL_TICKS, SCAN_INTERVAL_TICKS } from "../platform/constants.js";
import { fromItemStack, toItemStack } from "../platform/items/itemConversion.js";
import { installItemGuard, onMarkedItemDestroyed } from "../platform/items/itemGuard.js";
import { onUninstall } from "../platform/lifecycle.js";
import { ExpectedSlots } from "../platform/scan/scanPass.js";
import { Revocations } from "../platform/scan/conflictRevocations.js";
import { ViewerInventory } from "../platform/scan/viewerInventory.js";
import { returnStrandedItems, settleUnscannedInputs } from "../platform/surface/closeSettlement.js";
import { isRestrictedError, type SpawnOutcome } from "../platform/surface/mountSequence.js";
import { SurfaceScanner } from "../platform/surface/surfaceScanner.js";
import { WrittenSlots } from "../platform/surface/writtenSlots.js";
import { BusyRetry } from "./busyRetry.js";
import { returnCloseEventItems, settleCloseEventInputs, subscribeVirtualClose } from "./closeEvents.js";
import { openErrorReasonOf, openFailureMessage, type VirtualOpenFailure } from "./openErrors.js";
import { type VirtualContainer, type VirtualContainerCloseReason } from "./virtualTypes.js";

/** Rescans of the viewer after closing, in ticks: the client applies cursor and inventory moves late. */
const CLOSE_SCRUB_DELAYS_TICKS: readonly number[] = [1, 5, 10];

/** The live host of each viewer: a close's delayed sweep hands copies to its successor's tracker. */
const activeHosts = new Map<string, VirtualHost>();

let isTeardownRegistered = false;

/** Closes every live virtual host on uninstall. */
const registerTeardown = (): void => {
    if (isTeardownRegistered) return;
    isTeardownRegistered = true;
    onUninstall(() => {
        isTeardownRegistered = false;
        for (const host of Array.from(activeHosts.values())) host.close("programmatic");
    });
};

/** The engine close reasons as the host contract names them. */
const CLOSE_REASON_BY_ENGINE: Readonly<Record<VirtualContainerCloseReason, CloseReason>> = {
    PlayerClosed: "player",
    PlayerDied: "invalidated",
    PlayerLeft: "invalidated",
    PlayerSpectating: "invalidated",
    ServerClosed: "programmatic",
    UserBusy: "timeout",
};

/** How a {@link VirtualHost} reports failures and tracking. */
export interface VirtualHostOptions {
    /** Receives platform failures. Defaults to the logger. */
    onError?: ((message: string) => void) | undefined;
    /** Receives interaction-tracking records. Silent by default. */
    onTrace?: ((message: string) => void) | undefined;
}

/**
 * `HostAdapter` over one `VirtualContainer`, reusing the entity backend's tracker, inventory diff
 * and anti-duplication sweeps. The scan polls once per tick and compares the container with what was
 * written, so the several item-change events one gesture raises collapse into a single diff and the
 * host's own writes never read back as clicks.
 */
export class VirtualHost implements HostAdapter {
    readonly slotCount: number;

    readonly #container: VirtualContainer;
    readonly #viewer: ViewerInventory;
    readonly #revocations: Revocations;
    readonly #expected: ExpectedSlots;
    readonly #written: WrittenSlots;
    readonly #scanner: SurfaceScanner;
    readonly #busyRetry: BusyRetry;
    readonly #onError: (message: string) => void;
    readonly #onTrace: ((message: string) => void) | undefined;
    #playerWritable: ReadonlySet<number> = new Set<number>();
    #mirrored: ReadonlySet<number> = new Set<number>();

    readonly #interactionHandlers = new Set<(interaction: HostInteraction) => void>();
    readonly #closeHandlers = new Set<(reason: CloseReason) => void>();

    #unsubscribeClose: Dispose | null = null;
    #unsubscribeGuard: Dispose | null = null;
    #openFailure: VirtualOpenFailure | null = null;
    #deferredMessage: string | null = null;
    #hasOpenedScreen = false;
    #isClosed = false;
    #isClosing = false;

    #openedAtTick = 0;
    #hasInteracted = false;

    /**
     * @param player The viewer.
     * @param container The engine container, already created.
     * @param options Error and trace channels.
     */
    constructor(player: Player, container: VirtualContainer, options: VirtualHostOptions = {}) {
        this.#container = container;
        this.slotCount = container.size;
        this.#onError = options.onError ?? ((message) => log({ level: "warn", source: "surface", message }));
        this.#onTrace = options.onTrace;

        this.#viewer = new ViewerInventory(player, {
            onError: (message) => this.#reportError(message),
            onTrace: (message) => this.#trace(message),
        });
        this.#revocations = new Revocations({
            takeBack: (item, amount) => this.#viewer.takeBack(item, amount),
            trace: (message) => this.#trace(message),
        });
        this.#expected = new ExpectedSlots(this.slotCount);
        this.#written = new WrittenSlots(this.#expected);
        this.#scanner = new SurfaceScanner(
            {
                slotCount: this.slotCount,
                expected: this.#expected,
                viewer: this.#viewer,
                container: () => this.#liveContainer(),
                readSlot: (index) => this.readSlot(index),
                restoreSlot: (index, item) => this.#writeSlot(index, this.#written.restorable(index, item), true),
                isPlayerWritable: (index) => this.#playerWritable.has(index),
                emit: (interaction) => this.#emitInteraction(interaction),
                isClosed: () => this.#isClosed,
                close: (reason) => this.close(reason),
                reportError: (message) => this.#reportError(message),
                trace: (message) => this.#trace(message),
            },
            {
                intervalTicks: SCAN_INTERVAL_TICKS,
                idleIntervalTicks: IDLE_SCAN_INTERVAL_TICKS,
            },
        );

        this.#busyRetry = new BusyRetry({
            isClosed: () => this.#isClosed,
            hasOpenedScreen: () => this.#hasOpenedScreen,
            isClosing: () => this.#isClosing,
            hasInteracted: () => this.#hasInteracted,
            openedAtTick: () => this.#openedAtTick,
            hasPlayer: () => this.player !== null,
            openScreen: () => this.openScreen(),
            openFailure: () => this.#openFailure,
            deferredMessage: () => this.#deferredMessage,
            stopScanner: () => this.#scanner.stop(),
            startScanner: () => this.#scanner.start(),
            restoreSlots: () => this.#restoreSlots(),
            finalizeBusy: () => this.#finalize(CLOSE_REASON_BY_ENGINE.UserBusy),
            trace: (message) => this.#trace(message),
            reportError: (message) => this.#reportError(message),
        });

        installItemGuard();
        this.#unsubscribeGuard = onMarkedItemDestroyed((probe, ownerId) => {
            if (this.#isClosed) return false;
            // Another player's throw is not this surface's take; only the viewer's own is held.
            if (ownerId !== undefined && ownerId !== this.#viewer.playerId) return false;
            return this.#scanner.resolveFromGround(probe, { shouldHold: ownerId !== undefined });
        });
        this.#subscribeClose();
    }

    /** Whether the surface has closed. */
    get isClosed(): boolean {
        return this.#isClosed;
    }

    /** The viewer, or `null` once they are gone. */
    get player(): Player | null {
        return this.#viewer.player;
    }

    /** The refusal that ended the open sequence, if one did. */
    get openFailure(): VirtualOpenFailure | null {
        return this.#openFailure;
    }

    /** Why the last open attempt was deferred, or `null`. */
    get deferredMessage(): string | null {
        return this.#deferredMessage;
    }

    /**
     * Asks the engine to show the screen.
     *
     * @returns `"deferred"` while the player is not ready or the previous screen is closing, `"failed"` for a final refusal.
     */
    openScreen(): SpawnOutcome {
        const player = this.player;
        if (!player) {
            this.#openFailure = { reason: "InvalidEntity", message: "[ContainerUI] The viewer is no longer valid." };
            return "failed";
        }

        // One virtual host per viewer: replace the open one, as the entity backend does.
        const previous = activeHosts.get(this.#viewer.playerId);
        if (previous && previous !== this) previous.close("programmatic");

        try {
            this.#container.open(player);
            this.#openFailure = null;
            this.#deferredMessage = null;
            this.#hasOpenedScreen = true;
            this.#openedAtTick = system.currentTick;
            return "spawned";
        } catch (error) {
            const reason = openErrorReasonOf(error);
            if (reason === "PlayerNotReady" || reason === "PreviousScreenClosing") {
                this.#trace(`virtual-open-deferred reason=${reason}`);
                this.#deferredMessage = openFailureMessage({ playerName: player.name, reason, error });
                return "deferred";
            }
            this.#openFailure = { reason, message: openFailureMessage({ playerName: player.name, reason, error }) };
            return "failed";
        }
    }

    /** Whether the container exists with the requested size. */
    isReady(): boolean {
        return this.#liveContainer()?.size === this.slotCount;
    }

    /**
     * Starts scanning once the screen is open.
     *
     * @returns Whether the surface went live.
     */
    activate(): boolean {
        if (this.#isClosed) return false;
        if (!this.isReady()) {
            this.#reportError(`Virtual container is not ready (expected ${this.slotCount} slots).`);
            return false;
        }
        this.#scanner.start();
        registerTeardown();
        activeHosts.set(this.#viewer.playerId, this);
        return true;
    }

    /**
     * Removes rendered copies from the viewer's inventory.
     *
     * @returns How many stacks were removed.
     */
    scrubPlayerInventory(): number {
        return this.#viewer.scrub();
    }

    /** {@inheritDoc HostAdapter.writeSlot} */
    writeSlot(index: number, item: ItemView | null): boolean | void {
        return this.#writeSlot(index, item, false);
    }

    /** Writes a slot; a scanner restore is never held back by the expected contents. */
    #writeSlot(index: number, item: ItemView | null, isRestore: boolean): boolean | void {
        if (this.#isClosed) return undefined;
        const container = this.#liveContainer();
        if (!container) return undefined;

        const isUiOwned = !this.#playerWritable.has(index);
        try {
            const stack = toItemStack(item, { isUiOwned });
            const isWritten = this.#scanner.writeSlot({ container, index, stack, isUiOwned, isRestore });
            if (isWritten) this.#written.record({ index, item, isUiOwned, stack });
            return isWritten;
        } catch (error) {
            this.#reportError(`Failed to write slot ${index}: ${String(error)}`);
            return undefined;
        }
    }

    /** {@inheritDoc HostAdapter.readSlot} */
    readSlot(index: number): ItemView | null {
        const container = this.#liveContainer();
        if (!container) return null;
        try {
            return fromItemStack(container.getItem(index));
        } catch (error) {
            this.#reportError(`Failed to read slot ${index}: ${String(error)}`);
            return null;
        }
    }

    /** {@inheritDoc HostAdapter.playSound} */
    playSound(soundId: string): void {
        try {
            this.player?.playSound(soundId);
        } catch (error) {
            this.#reportError(`Failed to play sound "${soundId}": ${String(error)}`);
        }
    }

    /** See `HostAdapter.takeBackFromViewer`. */
    takeBackFromViewer(item: ItemView): void {
        this.#revocations.request(item);
    }

    /** See `HostAdapter.giveToViewer`. */
    giveToViewer(item: ItemView): void {
        const isGiven = this.#viewer.returnItem(null, item) !== null;
        this.#trace(`conflict-given-back item=${item.typeId} amount=${item.amount ?? 1} ok=${isGiven}`);
    }

    /**
     * Accepts storage mirrors, whose source keeps the real item, and refuses plain inputs: a
     * virtual container's own items do not survive a reload.
     *
     * @throws {RangeError} When the tree declares an input that is not a mirror.
     */
    setPlayerWritableSlots(indices: ReadonlySet<number>, mirrored: ReadonlySet<number> = new Set<number>()): void {
        const unmirrored = [...indices].filter((index) => !mirrored.has(index));
        if (unmirrored.length > 0) {
            const [first] = unmirrored;
            throw new RangeError(
                `[ContainerUI] Virtual containers support storage mirrors only; slot ${first} is a plain input. Use a ContainerFormData surface for player-owned items.`,
            );
        }
        this.#playerWritable = indices;
        this.#mirrored = mirrored;
    }

    /** {@inheritDoc HostAdapter.onInteraction} */
    onInteraction(handler: (interaction: HostInteraction) => void): Dispose {
        this.#interactionHandlers.add(handler);
        return () => {
            this.#interactionHandlers.delete(handler);
        };
    }

    /** {@inheritDoc HostAdapter.onClose} */
    onClose(handler: (reason: CloseReason) => void): Dispose {
        this.#closeHandlers.add(handler);
        return () => {
            this.#closeHandlers.delete(handler);
        };
    }

    /**
     * Closes the surface: returns loose items, asks the engine to close the screen, sweeps the viewer.
     * Idempotent.
     *
     * @param reason Why it closes.
     */
    close(reason: CloseReason = "programmatic"): void {
        if (this.#isClosed || this.#isClosing) return;
        this.#isClosing = true;
        this.#busyRetry.cancel();

        // The engine never showed this screen: there is nothing to return or sweep, and touching the
        // player could disturb a menu another surface already has open.
        if (!this.#hasOpenedScreen) {
            this.#finalize(reason, undefined, false);
            return;
        }

        // Settle mirror edits made since the last scan while the core is still mounted.
        settleUnscannedInputs({
            playerWritable: this.#playerWritable,
            expected: this.#expected,
            probe: (index) => this.#scanner.probe(index),
            read: (index) => this.readSlot(index),
            emit: (interaction) => this.#emitInteraction(interaction),
        });
        // Give back what a player put into a storage button before the container is emptied.
        this.#scanner.rescueStorageButtons();
        this.#returnContainerItems();
        if (this.#liveContainer()) {
            const player = this.player;
            try {
                this.#container.close(player ?? undefined);
            } catch (error) {
                if (isRestrictedError(error)) {
                    system.run(() => {
                        try {
                            this.#container.close(player ?? undefined);
                        } catch {
                            // The engine's read-only window is over either way; the screen closes itself.
                        }
                    });
                } else {
                    this.#reportError(`Failed to close the virtual container: ${String(error)}`);
                }
            }
        }
        this.#finalize(reason);
    }

    /** Repaints every slot after a reopen, before the scan sees the engine's emptied container. */
    #restoreSlots(): void {
        for (let index = 0; index < this.slotCount; index++) {
            this.#writeSlot(index, this.#written.restorable(index, this.#expected.view(index)), true);
        }
    }

    /** The container, or `null` once the engine invalidated it. */
    #liveContainer(): Container | null {
        return this.#container.isValid ? this.#container : null;
    }

    /** Subscribes to this container's close event. */
    #subscribeClose(): void {
        this.#unsubscribeClose = subscribeVirtualClose({
            playerId: this.#viewer.playerId,
            isClosed: () => this.#isClosed,
            hasOpenedScreen: () => this.#hasOpenedScreen,
            isViewedBy: (playerId) => this.#container.getViewers().some((viewer) => viewer.id === playerId),
            shouldRetryBusy: (reason) => this.#busyRetry.shouldRetry(reason),
            retryBusy: () => this.#busyRetry.retry(),
            finalize: (reason, items) => this.#finalize(CLOSE_REASON_BY_ENGINE[reason] ?? "programmatic", items),
            reportError: (message) => this.#reportError(message),
        });
    }

    /** Returns the real items left in the container, then empties it. */
    #returnContainerItems(): void {
        returnStrandedItems({
            container: this.#liveContainer(),
            slotCount: this.slotCount,
            mirrored: this.#mirrored,
            entity: null,
            returnToPlayer: (item) => this.#viewer.returnItem(null, item),
            trace: (message) => this.#trace(message),
            reportError: (message) => this.#reportError(message),
        });
    }

    /** Stops the scan and the guard, sweeps the viewer, and fires the close handlers once. */
    #finalize(reason: CloseReason, items?: ArrayLike<ItemStack | undefined>, shouldSweep = true): void {
        if (this.#isClosed) return;
        this.#isClosed = true;
        this.#busyRetry.cancel();

        this.#scanner.stop();
        this.#unsubscribeClose?.();
        this.#unsubscribeClose = null;
        this.#unsubscribeGuard?.();
        this.#unsubscribeGuard = null;
        // Leave the registry before the sweeps: a successor opened by a close handler owns what
        // the delayed passes find, so its tracker can resolve a click on its own buttons.
        if (activeHosts.get(this.#viewer.playerId) === this) activeHosts.delete(this.#viewer.playerId);

        if (shouldSweep) {
            // A close the engine started may carry edits the last scan never saw.
            if (items) {
                settleCloseEventInputs({
                    items,
                    playerWritable: this.#playerWritable,
                    expected: this.#expected,
                    emit: (interaction) => this.#emitInteraction(interaction),
                });
            }
            this.#revocations.settle();
            this.#viewer.discardMarkedCursor();
            if (items) {
                // A throw while returning close-event items must never skip the sweeps and handlers.
                try {
                    returnCloseEventItems({
                        items,
                        skipSlots: this.#mirrored,
                        returnItem: (item) => this.#viewer.returnItem(null, item),
                        trace: (message) => this.#trace(message),
                    });
                } catch (error) {
                    this.#reportError(`Failed to return close-event items: ${String(error)}`);
                }
            }
            this.#scrubAfterClose();
            for (const delayTicks of CLOSE_SCRUB_DELAYS_TICKS) system.runTimeout(() => this.#scrubAfterClose(), delayTicks);
        }
        this.#viewer.dispose();

        for (const handler of Array.from(this.#closeHandlers)) {
            try {
                handler(reason);
            } catch (error) {
                this.#reportError(`Close handler threw: ${String(error)}`);
            }
        }
    }

    /**
     * Sweeps the viewer after this surface closed. While a successor is live it sweeps instead:
     * what it removes reaches its tracker, which owns the copies of its own buttons.
     */
    #scrubAfterClose(): void {
        const current = activeHosts.get(this.#viewer.playerId);
        if (current && current !== this && !current.isClosed) {
            current.scrubPlayerInventory();
            return;
        }
        this.#viewer.scrub();
    }

    #emitInteraction(interaction: HostInteraction): void {
        this.#hasInteracted = true;
        for (const handler of Array.from(this.#interactionHandlers)) {
            try {
                handler(interaction);
            } catch (error) {
                this.#reportError(`Interaction handler threw: ${String(error)}`);
            }
        }
    }

    #trace(message: string): void {
        this.#onTrace?.(message);
    }

    #reportError(message: string): void {
        this.#onError(message);
    }
}
