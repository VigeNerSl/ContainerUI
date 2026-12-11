/** Installing the stable backend: the shared runtime plus the entity surface and held-storage hooks. */

import type { Scheduler } from "../../core/index.js";
import { installCoreRuntime } from "../coreRuntime.js";
import { installItemGuard } from "../items/itemGuard.js";
import { installHeldHooks } from "../items/heldHooks.js";
import { installSurfaceHooks } from "./surfaceRegistry.js";

/**
 * Installs the shared runtime, the menu surface hooks and the held-storage hooks. Idempotent;
 * `openContainer` calls it. Call it at startup: the guard then sweeps every player who joins after
 * a restart, and menu entities left by a restart or a reload are removed, before any menu opens.
 * Options apply to the first call only.
 *
 * @param options `budgetMs`: milliseconds of work per flush. Defaults to 8.
 * @returns The scheduler.
 */
export const installBedrockRuntime = (options: { budgetMs?: number | undefined } = {}): Scheduler => {
    installItemGuard();
    installSurfaceHooks();
    installHeldHooks();
    return installCoreRuntime(options);
};
