/**
 * Checks that the Virtual entry keeps up with the stable one:
 *
 * Every value `src/platform/index.ts` exports must be exported directly by `src/VirtualFormData.ts`,
 * or be named in `NOT_IN_VIRTUAL` below. The Virtual entry lists its helpers by hand, so without this
 * check a new stable export can be left out of it.
 */

import { readFileSync } from "node:fs";

const PLATFORM_ENTRY = "src/platform/index.ts";
const VIRTUAL_ENTRY = "src/VirtualFormData.ts";

/** Left out on purpose: the entity menu, block containers and held items, which need entities the Virtual packs lack, and internals. */
const NOT_IN_VIRTUAL = [
    "openContainer",
    "installBedrockRuntime",
    "ContainerFormData",
    "runMountSequence",
    "classifySpawnError",
    "BedrockSurface",
    "installItemGuard",
    "onMarkedItemDestroyed",
    "InteractionTracker",
    "ExpectedSlots",
    "isSameItemKind",
    "BlockStorage",
    "registerBlockContainer",
    "findBlockStorageEntity",
    "claimBlockStorageEntity",
    "setBlockContainerLogger",
    "installBlockSneak",
    "installHeldItem",
    "openHeldStorage",
    "registerHeldSource",
    "shulkerBoxSource",
    "enderChestSource",
    "NAMESPACE",
    "openEventFor",
    "containerGroupFor",
    "SURFACE_ENTITY_TYPE_ID",
    "SUPPORTED_SIZES",
    "SIZE_TITLE_PREFIX",
    "UI_ITEM_MARKER_PROPERTY",
    "LEGACY_UI_ITEM_MARKER",
    "ITEM_ENTITY_TYPE_ID",
    "MAX_VIEW_DISTANCE",
    "CLICK_OPEN_WAIT_TICKS",
    "MOUNT_MAX_WAIT_TICKS",
    "MOUNT_MAX_SPAWN_ATTEMPTS",
    "SCAN_INTERVAL_TICKS",
    "IDLE_SCAN_INTERVAL_TICKS",
    "WATCHDOG_INTERVAL_TICKS",
    "STORAGE_ENTITY_TYPE_ID",
    "STORAGE_ENTITY_TAG",
    "STORAGE_WATCH_INTERVAL_TICKS",
    "BLOCK_KEY_PROPERTY",
    "BLOCK_COMPONENT_PROPERTY",
    "STORAGE_UUID_PROPERTY",
    "HIDDEN_TAG",
];

const EXPORT_BLOCK_PATTERN = /export\s+(type\s+)?\{([\s\S]*?)\}/g;
const EXPORT_DECLARATION_PATTERN = /export\s+(?:const|let|function|class)\s+([A-Za-z_$][\w$]*)/g;

/** Explicitly exported names. With `ignoreTypes`, type-only blocks and entries are skipped. `a as b` counts as `b`. */
const exportedNames = (source, { ignoreTypes }) => {
    const names = [];
    for (const match of source.matchAll(EXPORT_BLOCK_PATTERN)) {
        if (ignoreTypes && match[1] !== undefined) continue;
        for (const raw of match[2].split(",")) {
            const entry = raw.trim().replace(/^type\s+/, "");
            if (entry !== "" && !(ignoreTypes && raw.trim().startsWith("type "))) {
                const [local, exported] = entry.split(/\s+as\s+/);
                names.push((exported ?? local).trim());
            }
        }
    }
    for (const match of source.matchAll(EXPORT_DECLARATION_PATTERN)) names.push(match[1]);
    return names;
};

const platformSource = readFileSync(PLATFORM_ENTRY, "utf8");
if (/^export\s+\*/m.test(platformSource)) throw new Error(`${PLATFORM_ENTRY}: list the names, this check cannot see through "export *"`);
const platformValues = new Set(exportedNames(platformSource, { ignoreTypes: true }));
const virtualValues = new Set(exportedNames(readFileSync(VIRTUAL_ENTRY, "utf8"), { ignoreTypes: false }));
const omitted = new Set(NOT_IN_VIRTUAL);

const missing = [...platformValues].filter((name) => !virtualValues.has(name) && !omitted.has(name)).sort();

if (missing.length > 0) {
    console.error(`\n  ${missing.length} stable value(s) missing from ${VIRTUAL_ENTRY}:\n`);
    for (const name of missing) {
        console.error(`  "${name}"`);
        console.error(`    export it from ${VIRTUAL_ENTRY} or name it in NOT_IN_VIRTUAL\n`);
    }
    process.exitCode = 1;
} else {
    console.log(`  virtual exports ok — ${platformValues.size} stable values accounted for`);
}
