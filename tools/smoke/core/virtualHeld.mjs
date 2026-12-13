/** A storage opened by click on a virtual container: ender chest, shulker box, a lost source, a close's last write, recovery and the sneak trigger. */

import { makeContainer as makePocket, makeShulkerSceneOf } from "./fixtures.mjs";

export const checkVirtualHeld = async ({ check, load, loadEngine, core }) => {
    const { ItemStack, world, __subscribers, __timeouts, __intervals, __world } = await loadEngine();
    const { shulkerBoxSource, enderChestSource } = await load("platform/items/heldSources.js");
    const { installHeldItem, openHeldStorage } = await load("platform-virtual/heldStorage.js");
    const { SHULKER_LOCK_PROPERTY, SHULKER_SESSION_PROPERTY } = await load("platform/constants.js");
    const { uninstallBedrockRuntime } = await load("platform/lifecycle.js");
    const originalGetDimension = world.getDimension;
    const originalGetEntity = world.getEntity;

    const fire = (key, event) => {
        for (const callback of __subscribers.get(key) ?? []) callback(event);
        return event;
    };
    const describe = (stacks) => (stacks ?? []).map((stack, index) => (stack ? `${index}:${stack.typeId.replace("minecraft:", "")}x${stack.amount}` : null)).filter(Boolean).join(",");
    const runTimeouts = () => {
        for (let round = 0; round < 50 && __timeouts.length > 0; round++) {
            for (const { callback } of __timeouts.splice(0)) callback();
        }
    };
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    const makeScene = makeShulkerSceneOf({ ItemStack, world });

    const shulkerHolding = (items) => {
        const stack = new ItemStack("minecraft:red_shulker_box");
        stack.shulkerContents = Array.from({ length: 27 }, (_unused, index) => items[index] ?? null);
        return stack;
    };

    let playerSeq = 0;
    /** A player holding `held` in slot 0, sneaking, with no entity: a virtual screen needs none. */
    const ownerIn = (scene, held) => {
        const pocket = makePocket(36);
        pocket.slots[0] = held;
        const player = {
            id: `player-virtual-${++playerSeq}`,
            name: "Alex",
            typeId: "minecraft:player",
            isValid: true,
            isSneaking: true,
            selectedSlotIndex: 0,
            location: { x: 10.5, y: 64, z: 10.5 },
            onScreenDisplay: { setActionBar: () => undefined },
            getComponent: (id) => (id === "minecraft:inventory" ? { container: pocket } : undefined),
            hasTag: () => false,
        };
        player.dimension = scene.dimension;
        scene.entities.set(player.id, player);
        return { player, pocket };
    };

    /** An owner with an ender chest holding diamonds in slot 0 and emeralds in slot 4. */
    const enderOwner = (scene) => {
        const made = ownerIn(scene, null);
        const ender = makePocket(27);
        ender.slots[0] = new ItemStack("minecraft:diamond", 3);
        ender.slots[4] = new ItemStack("minecraft:emerald", 5);
        const ownComponent = made.player.getComponent;
        made.player.getComponent = (id) => (id === "minecraft:ender_inventory" ? { container: ender } : ownComponent(id));
        return { ...made, ender };
    };

    /** Every screen the fake manager created, newest last. */
    const screens = [];
    const makeScreen = ({ size, title }) => {
        const slots = new Array(size).fill(undefined);
        const container = {
            isValid: true,
            size,
            title,
            slots,
            viewers: [],
            openedFor: [],
            openError: null,
            getItem: (index) => slots[index]?.clone(),
            setItem: (index, stack) => {
                if (!container.isValid) throw new Error("InvalidContainerError");
                if (!Number.isInteger(index) || index < 0 || index >= size) throw new Error("RangeError: no such slot");
                slots[index] = stack?.clone();
            },
            clearAll: () => {
                if (container.isValid) slots.fill(undefined);
            },
            open: (player) => {
                if (container.openError) {
                    const error = new Error(`open refused: ${container.openError}`);
                    error.reason = container.openError;
                    throw error;
                }
                if (!container.isValid) throw new Error("InvalidContainerError");
                if (!container.viewers.some((viewer) => viewer.id === player.id)) container.viewers.push(player);
                container.openedFor.push(player.id);
            },
            close: (player) => {
                const before = container.viewers.length;
                container.viewers = player ? container.viewers.filter((viewer) => viewer.id !== player.id) : [];
                container.isValid = false;
                return before - container.viewers.length;
            },
            getViewers: () => [...container.viewers],
        };
        screens.push(container);
        return container;
    };
    world.virtualContainerManager = { create: (options) => makeScreen(options) };
    const lastScreen = () => screens.at(-1);

    /** The close event's contents: array-like, as the engine's, with no iterator. */
    const itemsOf = (container) => {
        const items = { length: container.size };
        for (let index = 0; index < container.size; index++) items[index] = container.slots[index]?.clone();
        return items;
    };

    const change = (screen, player, slot) => fire("after:virtualContainerItemChange", { container: screen, player, slot });
    const closeScreen = (screen, player, reason = "PlayerClosed") => fire("after:virtualContainerClose", { container: screen, player, reason, items: itemsOf(screen) });
    const openEnder = (player, events) => openHeldStorage(player, { source: enderChestSource(), title: "Ender chest", onEvent: (event) => events?.push(event.kind) });

    // Entity hooks from the earlier section would settle the same players: leave only this backend.
    uninstallBedrockRuntime();

    console.log("\n  an ender chest on a virtual screen\n");
    try {
        {
            const scene = makeScene();
            const { player, ender } = enderOwner(scene);
            const events = [];
            // The pack installs at startup, where the engine refuses the world until the next tick.
            __world.isEarlyExecution = true;
            const isOpen = await openEnder(player, events);
            const screen = lastScreen();
            check("a startup install waits for the tick to read the world", !__world.isEarlyExecution && isOpen, `${__world.isEarlyExecution} ${isOpen}`);
            check("an ender chest opens a virtual screen at once", isOpen && screen.openedFor.includes(player.id) && screen.size === 27, `${isOpen} ${screen.openedFor.join(",")}`);
            check("the screen shows the real items", describe(screen.slots) === "0:diamondx3,4:emeraldx5", describe(screen.slots));
            check("a second open is refused", (await openEnder(player)) === false);

            screen.slots[0] = undefined;
            screen.slots[2] = new ItemStack("minecraft:apple", 4);
            change(screen, player, 2);
            check("a change is written in the item-change event", describe(ender.slots) === "2:applex4,4:emeraldx5", describe(ender.slots));

            closeScreen(screen, player);
            check("closing leaves the ender chest as the screen showed it", describe(ender.slots) === "2:applex4,4:emeraldx5", describe(ender.slots));
            check("and the open is gone, so it opens again", (await openEnder(player)) === true);
            closeScreen(lastScreen(), player);
        }

        console.log("\n  a shulker box on a virtual screen\n");
        {
            const scene = makeScene();
            const { player, pocket } = ownerIn(scene, shulkerHolding([new ItemStack("minecraft:diamond", 3), new ItemStack("minecraft:emerald", 5)]));
            const isOpen = await openHeldStorage(player, { source: shulkerBoxSource(), title: "Shulker box" });
            const screen = lastScreen();
            check("a shulker box opens a virtual screen showing its contents", isOpen && describe(screen.slots) === "0:diamondx3,1:emeraldx5", describe(screen.slots));
            check("the shulker is marked and locked in its slot while open", typeof pocket.slots[0]?.getDynamicProperty(SHULKER_SESSION_PROPERTY) === "string" && pocket.slots[0]?.lockMode === "slot", pocket.slots[0]?.lockMode);

            screen.slots[0] = undefined;
            screen.slots[2] = new ItemStack("minecraft:apple", 4);
            screen.slots[3] = new ItemStack("minecraft:blue_shulker_box");
            change(screen, player, 2);
            check("a change is written into the shulker", describe(pocket.slots[0]?.shulkerContents) === "1:emeraldx5,2:applex4", describe(pocket.slots[0]?.shulkerContents));
            check("a shulker put into a shulker goes back to the owner", pocket.slots.some((slot) => slot?.typeId === "minecraft:blue_shulker_box") && !screen.slots[3], describe(pocket.slots));

            closeScreen(screen, player);
            check("closing leaves the shulker with what the screen showed", describe(pocket.slots[0]?.shulkerContents) === "1:emeraldx5,2:applex4", describe(pocket.slots[0]?.shulkerContents));
            check("unmarked, with its own lock back", pocket.slots[0]?.getDynamicProperty(SHULKER_SESSION_PROPERTY) === undefined && pocket.slots[0]?.lockMode === "none" && pocket.slots[0]?.getDynamicProperty(SHULKER_LOCK_PROPERTY) === undefined, pocket.slots[0]?.lockMode);
        }

        console.log("\n  a source that is gone, and a close's last write\n");
        {
            const scene = makeScene();
            const { player, pocket } = ownerIn(scene, null);
            let released = 0;
            const events = [];
            const source = {
                kind: "lost",
                read: () => [new ItemStack("minecraft:diamond", 3)],
                write: () => {
                    throw new Error("the vault is gone");
                },
                release: () => released++,
            };
            await openHeldStorage(player, { source, onEvent: (event) => events.push(event.detail ?? event.kind) });
            const screen = lastScreen();
            screen.slots[0] = new ItemStack("minecraft:gold_ingot", 2);
            change(screen, player, 0);
            check("a source that is gone ends the open and releases", !screen.isValid && released === 1 && events.at(-1) === "reason=source-lost error=Error: the vault is gone", events.join(","));
            check("only what the owner added since the last write goes back", pocket.slots.some((slot) => slot?.typeId === "minecraft:gold_ingot" && slot.amount === 2) && !pocket.slots.some((slot) => slot?.typeId === "minecraft:diamond"), describe(pocket.slots));

            const { player: closer, ender } = enderOwner(makeScene());
            await openEnder(closer);
            const open = lastScreen();
            // No item-change event and no tick: only the close event carries this edit.
            open.slots[0] = undefined;
            open.slots[3] = new ItemStack("minecraft:apple", 1);
            closeScreen(open, closer);
            check("the close event's contents are written before the release", describe(ender.slots) === "3:applex1,4:emeraldx5", describe(ender.slots));
        }

        console.log("\n  a close the storage cannot take\n");
        {
            const probeSource = () => ({
                kind: "probe",
                read: () => [new ItemStack("minecraft:paper", 1)],
                write: () => ({ refused: [] }),
            });
            const scene = makeScene();
            const { player } = ownerIn(scene, null);
            let writes = 0;
            let released = 0;
            let held;
            const source = {
                kind: "retry",
                read: () => [new ItemStack("minecraft:diamond", 3), undefined],
                write: ({ stacks }) => {
                    writes++;
                    if (writes < 3) return undefined;
                    held = stacks.map((stack) => stack?.clone());
                    return { refused: [] };
                },
                release: () => released++,
            };
            await openHeldStorage(player, { source });
            const screen = lastScreen();
            // No item-change event and no tick: only the close event carries this edit.
            screen.slots[0] = undefined;
            screen.slots[1] = new ItemStack("minecraft:apple", 2);
            const start = __intervals.length;
            closeScreen(screen, player);
            const isRefused = await openHeldStorage(player, { source: probeSource() });
            check("a close the storage cannot take is retried, not released", released === 0 && writes === 1 && !isRefused, `released=${released} writes=${writes} refused=${isRefused}`);
            const retry = __intervals[start];
            retry();
            check("a retry that still fails keeps the open", released === 0 && writes === 2, `released=${released} writes=${writes}`);
            retry();
            check("the close is written once a retry succeeds", released === 1 && describe(held) === "1:applex2", `released=${released} held=${describe(held)}`);
            check("and only then does the storage open again", (await openHeldStorage(player, { source: probeSource() })) === true);
            closeScreen(lastScreen(), player);

            const stuckScene = makeScene();
            const { player: owner } = ownerIn(stuckScene, null);
            let stuckWrites = 0;
            let stuckReleased = 0;
            const stuck = {
                kind: "stuck",
                read: () => [new ItemStack("minecraft:diamond", 3), undefined],
                write: () => {
                    stuckWrites++;
                    return undefined;
                },
                release: () => stuckReleased++,
            };
            await openHeldStorage(owner, { source: stuck });
            const stuckScreen = lastScreen();
            stuckScreen.slots[1] = new ItemStack("minecraft:apple", 2);
            const stuckStart = __intervals.length;
            const records = [];
            core.setLogger((record) => records.push(record));
            try {
                closeScreen(stuckScreen, owner);
                const retryStuck = __intervals[stuckStart];
                for (let tick = 1; tick < 100 && stuckReleased === 0; tick++) retryStuck();
            } finally {
                core.setLogger(null);
            }
            check("a close that never succeeds is released at last", stuckReleased === 1 && stuckWrites === 100, `released=${stuckReleased} writes=${stuckWrites}`);
            check("with a warning naming the slots that differ", records.some((record) => record.level === "warn" && record.message.includes("virtual-held-close-retry-failed slots=1")), records.map((record) => record.message).join(" | "));
        }

        console.log("\n  a restart's leftovers, and an item that opens a virtual screen\n");
        {
            const scene = makeScene();
            const held = shulkerHolding([new ItemStack("minecraft:diamond", 3)]);
            const { player, pocket } = ownerIn(scene, held);
            held.setDynamicProperty(SHULKER_SESSION_PROPERTY, "old-session");
            held.setDynamicProperty(SHULKER_LOCK_PROPERTY, "inventory");
            held.lockMode = "slot";
            fire("after:playerSpawn", { player, initialSpawn: true });
            runTimeouts();
            check("a shulker left marked by a restart is released when its owner joins", pocket.slots[0]?.lockMode === "inventory" && pocket.slots[0]?.getDynamicProperty(SHULKER_SESSION_PROPERTY) === undefined && describe(pocket.slots[0]?.shulkerContents) === "0:diamondx3", pocket.slots[0]?.lockMode);

            installHeldItem({
                matches: (item) => item.typeId === "addon:backpack",
                source: () => ({ kind: "backpack", read: () => [new ItemStack("minecraft:bread", 2)], write: () => ({ refused: [] }) }),
                title: "Backpack",
            });
            const triggerScene = makeScene();
            const { player: sneaking } = ownerIn(triggerScene, new ItemStack("addon:backpack"));
            __timeouts.length = 0;
            fire("after:playerButtonInput", { button: "Sneak", newButtonState: "Pressed", player: sneaking });
            for (const { callback } of __timeouts.splice(0)) callback();
            await flush();
            const screen = lastScreen();
            check("sneaking with a registered item opens its virtual screen at once", screen.openedFor.includes(sneaking.id) && describe(screen.slots) === "0:breadx2" && screen.title.endsWith("Backpack"), `${screen.openedFor.join(",")} ${describe(screen.slots)} ${screen.title}`);
            closeScreen(screen, sneaking);
        }

        console.log("\n  an owner who leaves with the screen open\n");
        {
            const { player, ender } = enderOwner(makeScene());
            await openEnder(player);
            const screen = lastScreen();
            screen.slots[0] = undefined;
            closeScreen(screen, player, "PlayerLeft");
            check("a close for a player who left writes nothing", describe(ender.slots) === "0:diamondx3,4:emeraldx5", describe(ender.slots));
        }

        console.log("\n  an uninstall while closing\n");
        {
            const scene = makeScene();
            const { player } = ownerIn(scene, null);
            let writes = 0;
            const source = {
                kind: "refuse",
                read: () => [new ItemStack("minecraft:diamond", 3), undefined],
                write: () => {
                    writes++;
                    return undefined;
                },
            };
            await openHeldStorage(player, { source });
            const screen = lastScreen();
            screen.slots[1] = new ItemStack("minecraft:apple", 2);
            const records = [];
            core.setLogger((record) => records.push(record));
            try {
                closeScreen(screen, player);
                const writesBeforeUninstall = writes;
                uninstallBedrockRuntime();
                check("an uninstall while closing makes one more write attempt", writes === writesBeforeUninstall + 1, `writes=${writesBeforeUninstall}->${writes}`);
                check(
                    "and warns with the slot the source never took",
                    records.some((record) => record.level === "warn" && record.message.includes("virtual-held-close-retry-failed slots=1")),
                    records.map((record) => record.message).join(" | "),
                );
            } finally {
                core.setLogger(null);
            }
        }
    } finally {
        world.getDimension = originalGetDimension;
        world.getEntity = originalGetEntity;
        world.virtualContainerManager = undefined;
        __world.isEarlyExecution = false;
    }
};
