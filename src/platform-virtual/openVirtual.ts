/** Opens a component tree on an engine `VirtualContainer` for a player. */

import { system, type Player } from "@minecraft/server";
import { mount, type App, type Child, type Diagnostic } from "../core/index.js";
import { MOUNT_MAX_WAIT_TICKS, SIZE_TITLE_PREFIX, surfaceNameTag } from "../platform/constants.js";
import { runMountSequence, type MountEvent } from "../platform/surface/mountSequence.js";
import { installCoreRuntime, logDiagnostic } from "../platform/coreRuntime.js";
import { VirtualHost } from "./virtualHost.js";
import { getVirtualContainerManager, type VirtualContainer } from "./virtualTypes.js";

/** Largest screen a `VirtualContainer` accepts. */
export const VIRTUAL_MAX_SIZE = 54;

/** Ticks to keep retrying an open the engine defers because the player is not ready yet (10 seconds at 1 tick each). */
const OPEN_MAX_ATTEMPTS = 200;

/** The title the screen shows: a layout prefix where one exists, the plain title otherwise. */
export const containerTitleFor = (size: number, title: string): string => {
    return SIZE_TITLE_PREFIX[size] ? surfaceNameTag(size, title) : title;
};

/** How {@link openVirtualContainer} opens a screen. */
export interface OpenVirtualOptions {
    /** Slot count, 1 to 54. The shared layouts cover 1, 5, 9, 18, 27, 36, 45 and 54. */
    size: number;
    /** Title shown on the screen's header. */
    title?: string | undefined;
    /** Receives layout mistakes, handler errors and platform failures. Defaults to the logger set by `setLogger`. */
    onDiagnostic?: ((diagnostic: Diagnostic) => void) | undefined;
    /** Observes the open sequence. */
    onMountEvent?: ((event: MountEvent) => void) | undefined;
    /** Receives interaction-tracking records. Silent by default. */
    onTrace?: ((message: string) => void) | undefined;
}

/** An open virtual-container screen. The same shape as `ContainerSession`. */
export interface VirtualContainerSession {
    /** The surface the menu renders onto. */
    readonly surface: VirtualHost;
    /** The mounted app, once the screen is live. */
    readonly app: App | null;
    /** Resolves when the menu closes. */
    readonly closed: Promise<void>;
    /** Closes the menu. */
    close(): void;
}

/** Checks the size before the engine is asked to create a container. */
const assertVirtualSize = (size: number): void => {
    if (!Number.isInteger(size) || size < 1 || size > VIRTUAL_MAX_SIZE) {
        throw new RangeError(
            `[ContainerUI] A virtual container holds 1 to ${VIRTUAL_MAX_SIZE} slots; ${size} is out of range.`,
        );
    }
};

/** Creates the engine container, with the size's title prefix so the JSON UI picks its grid. */
const createVirtualContainer = ({ size, title }: { size: number; title: string }): VirtualContainer => {
    const manager = getVirtualContainerManager();
    if (!manager) {
        throw new Error(
            "[ContainerUI] Virtual containers are unavailable: the pack must enable the @minecraft/server beta API.",
        );
    }

    try {
        return manager.create({ size, title: containerTitleFor(size, title) });
    } catch (error) {
        throw new Error(`[ContainerUI] Could not create a ${size}-slot virtual container: ${String(error)}`);
    }
};

/**
 * Opens `element` on a virtual container for `player`. Call it from normal script execution, not
 * from a `beforeEvents` handler: the engine refuses container writes in that read-only window.
 *
 * @param player The viewer.
 * @param element The tree, or a function returning it.
 * @param options Size, title and observers.
 * @returns The session.
 * @throws {RangeError} For a size outside 1..54.
 * @throws {Error} When the engine refuses the open, such as another container screen already being open.
 * @example
 * openVirtualContainer(player, () => <Shop player={player} />, { size: 27, title: "§dShop" });
 */
export const openVirtualContainer = (
    player: Player,
    element: Child | (() => Child),
    options: OpenVirtualOptions,
): VirtualContainerSession => {
    const { size, title, onDiagnostic, onMountEvent, onTrace } = options;
    assertVirtualSize(size);
    installCoreRuntime();

    const reportDiagnostic = onDiagnostic ?? logDiagnostic;
    const container = createVirtualContainer({ size, title: title ?? "Container" });
    const surface = new VirtualHost(player, container, {
        onError: (message) => reportDiagnostic({ kind: "platform-error", message }),
        onTrace,
    });

    let app: App | null = null;
    const closed = new Promise<void>((resolve) => {
        surface.onClose(() => {
            app?.unmount();
            resolve();
        });
    });

    let hasReturned = false;
    runMountSequence({
        maxWaitTicks: MOUNT_MAX_WAIT_TICKS,
        maxSpawnAttempts: OPEN_MAX_ATTEMPTS,
        spawn: () => surface.openScreen(),
        isInventoryReady: () => surface.isReady(),
        activate: () => {
            try {
                app = mount(element, surface, { onDiagnostic: reportDiagnostic });
                if (surface.activate()) return true;
                app.unmount();
                app = null;
                return false;
            } catch (error) {
                reportDiagnostic({
                    kind: "platform-error",
                    message: `Failed to mount the virtual container: ${String(error)}`,
                    detail: error,
                });
                app?.unmount();
                app = null;
                return false;
            }
        },
        scheduleTick: (callback) => {
            system.runTimeout(callback, 1);
        },
        isAborted: () => surface.isClosed,
        report: (vigenersl) => {
            const { kind } = vigenersl;
            onMountEvent?.(vigenersl);
            // The first attempt runs before this function returns: its failure is thrown below.
            if (kind === "spawn-deferred" || (kind === "spawn-failed" && !hasReturned)) return;
            if (kind === "inventory-ready" || kind === "mounted") return;

            const failure = surface.openFailure;
            reportDiagnostic({
                kind: "platform-error",
                message: failure?.message ?? surface.deferredMessage ?? `Virtual container open failed (${kind}).`,
            });
            surface.close("invalidated");
        },
    });
    hasReturned = true;

    const failure = surface.openFailure;
    if (failure) {
        surface.close("invalidated");
        throw new Error(failure.message);
    }

    return {
        surface,
        get app() {
            return app;
        },
        closed,
        close: () => surface.close("programmatic"),
    };
};
