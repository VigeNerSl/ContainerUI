/** Checks when the interaction tracker counts a physical change as a click, and what a repaint may overwrite, against in-memory worlds. */

import { runSuite } from "../harness.mjs";
import { checkActions } from "./actions.mjs";
import { checkCollectAll } from "./collectAll.mjs";
import { checkGestures } from "./gestures.mjs";
import { checkInsertions } from "./insertions.mjs";
import { checkLateEvents } from "./lateEvents.mjs";
import { checkLookalikes } from "./lookalikes.mjs";
import { checkLots } from "./lots.mjs";
import { checkMirrorContents } from "./mirrorContents.mjs";
import { checkSameProbe } from "./sameProbe.mjs";
import { checkTakes } from "./takes.mjs";
import { worldFactory } from "./world.mjs";

const SECTIONS = [checkTakes, checkLookalikes, checkGestures, checkActions, checkInsertions, checkLateEvents, checkLots, checkCollectAll, checkSameProbe, checkMirrorContents];

await runSuite({ label: "interaction", passed: "deferred interaction ok", crashed: "interaction smoke failed", engine: "core.js" }, async ({ check, load, loadEngine }) => {
    const tracker = await load("platform/scan/scanPass.js");
    const context = { check, makeWorld: worldFactory(tracker), load, loadEngine };
    for (const section of SECTIONS) await section(context);
});
