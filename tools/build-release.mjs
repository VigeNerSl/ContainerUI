/**
 * Builds the files a GitHub release carries, into `release/`. Three builds come from one source:
 *
 *   ContainerUI-<version>.zip|.mcaddon          Entity: the menu and storage entities, no virtual entry
 *   ContainerUI-<version>-Virtual.zip|.mcaddon  Virtual: the beta virtual entry and the virtual storage entity
 *   ContainerUI-<version>-Full.zip|.mcaddon     Full: both entries and every pack file
 *
 * Each `.zip` is for add-on authors who copy folders: only the library modules reachable from that
 * build's entry files, both shared packs, the licence and a short install note. Each `.mcaddon` is
 * for players: the two shared packs, which the game imports with a double click.
 *
 * Run `npm run build:release`; it builds `dist/` first. The packs are generated fresh from `dist/`,
 * never taken from an earlier `pack/` folder.
 *
 * Usage: node tools/build-release.mjs
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { LIBRARY_VERSION, REPOSITORY_URL } from "./pack-manifest.mjs";
import { VARIANTS } from "./variants.mjs";
import { buildZip, readFolder } from "./zip.mjs";

const RELEASE_FOLDER = "release";
const STAGE_FOLDER = join(RELEASE_FOLDER, ".stage");
const DIST_ROOT = resolve("dist");
const NAME = `ContainerUI-${LIBRARY_VERSION}`;

/** The folders the game sees, as the zip and the .mcaddon name them. */
const BEHAVIOUR_FOLDER = "ContainerUI_BP";
const RESOURCE_FOLDER = "ContainerUI_RP";

const fail = (message) => {
    console.error(`\n  ${message}\n`);
    process.exit(1);
};

const isFile = (path) => existsSync(path) && statSync(path).isFile();

if (!existsSync(DIST_ROOT)) fail("dist/ is missing: run `npm run build:release`, which builds it first.");
for (const variant of Object.values(VARIANTS)) {
    const missing = variant.entries.find((entry) => !isFile(join(DIST_ROOT, entry)));
    if (missing) fail(`dist/${missing} is missing: run \`npm run build:release\`, which builds it first.`);
}
if (!isFile(join(DIST_ROOT, "LICENSE"))) fail("dist/LICENSE is missing: rebuild dist/ first.");

rmSync(RELEASE_FOLDER, { recursive: true, force: true });
mkdirSync(STAGE_FOLDER, { recursive: true });

/** Files placed under `prefix/`. */
const under = (prefix, entries) => entries.map(({ path, contents }) => ({ path: `${prefix}/${path}`, contents }));

/** Generates `variant`'s packs into its own stage folder and returns them with the behaviour UUID. */
const generatePacks = (variant) => {
    const stage = join(STAGE_FOLDER, variant.key);
    const generated = spawnSync("node", ["tools/generate-pack.mjs", stage, `--variant=${variant.key}`], { stdio: "ignore" });
    if (generated.status !== 0) {
        fail(`generating the ${variant.label} packs failed: run \`node tools/generate-pack.mjs ${stage} --variant=${variant.key}\` to see why.`);
    }
    return {
        behaviour: readFolder(join(stage, "BP")),
        resource: readFolder(join(stage, "RP")),
        behaviourUuid: JSON.parse(readFileSync(join(stage, "BP/manifest.json"), "utf8")).header.uuid,
    };
};

/** The import and re-export specifiers of one compiled module. */
const moduleSpecifiers = (fileName, sourceText) => {
    const source = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const specifiers = [];
    const visit = (node) => {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
            specifiers.push(node.moduleSpecifier.text);
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return specifiers;
};

const toArchivePath = (absolute) => relative(DIST_ROOT, absolute).split(sep).join("/");

/** Every compiled module reachable from `variant`'s entry files, as `absolute path -> bytes`. */
const reachableModules = (variant) => {
    const pending = variant.entries.map((entry) => resolve(DIST_ROOT, entry));
    const found = new Map();
    while (pending.length > 0) {
        const absolute = pending.pop();
        if (found.has(absolute)) continue;
        if (!isFile(absolute)) fail(`${variant.label} build: ${toArchivePath(absolute)} does not exist in dist/.`);
        const contents = readFileSync(absolute);
        found.set(absolute, contents);
        for (const specifier of moduleSpecifiers(absolute, contents.toString("utf8"))) {
            if (!specifier.startsWith(".")) continue;
            const target = resolve(dirname(absolute), specifier);
            if (!isFile(target)) fail(`${variant.label} build: ${toArchivePath(absolute)} imports ${specifier}, which does not resolve.`);
            pending.push(target);
        }
    }
    return found;
};

/** The files under `ContainerUI/`: the reachable modules, their declarations, the licence and logos. */
const libraryFiles = (variant) => {
    const files = new Map();
    for (const [absolute, contents] of reachableModules(variant)) {
        files.set(toArchivePath(absolute), contents);
        if (!absolute.endsWith(".js")) continue;
        const declaration = `${absolute.slice(0, -3)}.d.ts`;
        if (isFile(declaration)) files.set(toArchivePath(declaration), readFileSync(declaration));
    }
    files.set("LICENSE", readFileSync(join(DIST_ROOT, "LICENSE")));
    for (const { path, contents } of readFolder(join(DIST_ROOT, "logo"))) files.set(`logo/${path}`, contents);
    return [...files].map(([path, contents]) => ({ path, contents }));
};

const importLinesOf = (variant) => {
    if (variant.key === "virtual") return ['  3. import { h, VirtualFormData } from "./ContainerUI/VirtualFormData.js";'];
    const entityLine = '  3. import { h, installBedrockRuntime, openContainer } from "./ContainerUI/ContainerFormData.js";';
    if (variant.key === "full") return [entityLine, '     For virtual containers: import { VirtualFormData } from "./ContainerUI/VirtualFormData.js";'];
    return [entityLine];
};

const betaLinesOf = (variant) => {
    if (variant.key === "virtual") return ["     The Virtual build needs the @minecraft/server beta API: enable Beta APIs in the world."];
    if (variant.key === "full") return ["     VirtualFormData.js needs the @minecraft/server beta API: enable Beta APIs in the world."];
    return [];
};

const installNoteOf = ({ variant, behaviourUuid }) => {
    const behaviourSummary = variant.hasEntities
        ? "the shared behaviour pack (no scripts, holds the menu and storage entities)"
        : "the shared behaviour pack (no scripts, the virtual storage entity and the flat glass)";
    const resourceSummary = variant.hasChestScreen
        ? "the shared resource pack (the menu screens and the flat glass)"
        : "the shared resource pack (the virtual container screen and the flat glass)";
    const russianEntry = {
        entity: "     точка входа — ContainerFormData.js.",
        virtual: "     точка входа — VirtualFormData.js; нужен beta API @minecraft/server.",
        full: "     точка входа — ContainerFormData.js, для виртуальных меню — VirtualFormData.js (нужен beta API @minecraft/server).",
    }[variant.key];

    return [
        `ContainerUI ${LIBRARY_VERSION} - ${variant.label} build`,
        REPOSITORY_URL,
        "",
        "What is in this archive",
        "  ContainerUI/        the library: copy it to <your behaviour pack>/scripts/ContainerUI",
        `  packs/${BEHAVIOUR_FOLDER}/  ${behaviourSummary}`,
        `  packs/${RESOURCE_FOLDER}/  ${resourceSummary}`,
        "  LICENSE, TRADEMARKS.md, CHANGELOG.md",
        "",
        "Install the packs, once per world",
        "  1. Copy the two folders in packs/ to the game's development folders:",
        `       ${BEHAVIOUR_FOLDER}  ->  development_behavior_packs`,
        `       ${RESOURCE_FOLDER}  ->  development_resource_packs`,
        "     In the Windows launcher (GDK) edition, the game's data folder is",
        "       %AppData%\\Minecraft Bedrock\\Users\\Shared\\games\\com.mojang",
        "  2. Activate ContainerUI BP in the world; it brings ContainerUI RP with it.",
        "",
        "In your add-on",
        "  1. Copy ContainerUI/ into your behaviour pack's scripts folder and keep the LICENSE inside it.",
        "  2. Add the shared pack to your behaviour pack's manifest.json dependencies:",
        `       { "uuid": "${behaviourUuid}", "version": [1, 0, 0] }`,
        ...importLinesOf(variant),
        ...betaLinesOf(variant),
        `     Documentation: ${REPOSITORY_URL}#readme`,
        "",
        "Установка (кратко)",
        "  1. Папки из packs/ скопируйте в development_behavior_packs и development_resource_packs игры.",
        "  2. Включите в мире ContainerUI BP: он сам подтянет ContainerUI RP.",
        "  3. Папку ContainerUI/ положите в scripts вашего набора поведения (файл LICENSE оставьте),",
        russianEntry,
        "",
    ].join("\n");
};

const outputs = [];
for (const variant of Object.values(VARIANTS)) {
    const { behaviour, resource, behaviourUuid } = generatePacks(variant);
    const archiveName = `${NAME}${variant.releaseSuffix}`;

    const archive = buildZip(
        under(archiveName, [
            { path: "INSTALL.txt", contents: Buffer.from(installNoteOf({ variant, behaviourUuid }), "utf8") },
            { path: "LICENSE", contents: readFileSync("LICENSE") },
            { path: "TRADEMARKS.md", contents: readFileSync("TRADEMARKS.md") },
            { path: "CHANGELOG.md", contents: readFileSync("CHANGELOG.md") },
            ...under("ContainerUI", libraryFiles(variant)),
            ...under(`packs/${BEHAVIOUR_FOLDER}`, behaviour),
            ...under(`packs/${RESOURCE_FOLDER}`, resource),
        ]),
    );

    const addon = buildZip([...under(BEHAVIOUR_FOLDER, behaviour), ...under(RESOURCE_FOLDER, resource)]);

    outputs.push({ file: `${archiveName}.zip`, bytes: archive }, { file: `${archiveName}.mcaddon`, bytes: addon });
}

rmSync(STAGE_FOLDER, { recursive: true, force: true });

console.log("");
for (const { file, bytes } of outputs) {
    writeFileSync(join(RELEASE_FOLDER, file), bytes);
    const hash = createHash("sha256").update(bytes).digest("hex");
    console.log(`  ${join(RELEASE_FOLDER, file)}  ${(bytes.length / 1024).toFixed(0)} KB  sha256 ${hash}`);
}
console.log("");
