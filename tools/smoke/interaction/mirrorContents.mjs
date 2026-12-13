/** A player-taken mirrored input is not repainted before the scan reads it; scanner restores still write, and a refused repaint still ends in a conflict. */

import { makeContainer, storageEntity } from "../core/fixtures.mjs";

export const checkMirrorContents = async ({ check, load, loadEngine }) => {
    console.log("\n  mirrored input repaints\n");
    const { ItemStack } = await loadEngine();
    const { ExpectedSlots } = await load("platform/scan/scanPass.js");
    const { SurfaceScanner } = await load("platform/surface/surfaceScanner.js");
    const { WrittenSlots } = await load("platform/surface/writtenSlots.js");
    const { ViewerInventory } = await load("platform/scan/viewerInventory.js");
    const { fromItemStack, toItemStack } = await load("platform/items/itemConversion.js");
    const { configureRuntime, createManualSchedulerHost, createMemoryStorage, createTestHost, h, mount, resetRuntime, signal, StorageSlots } = await load("core/index.js");

    /** A surface slot, a player, and the real scanner over them. */
    const makeScene = () => {
        const player = { ...storageEntity(ItemStack, 36), id: "mirror-player", name: "Alex" };
        player.inputInfo = { lastInputModeUsed: "KeyboardAndMouse" };
        const container = makeContainer(9);
        const expected = new ExpectedSlots(9);
        const written = new WrittenSlots(expected);
        const emitted = [];
        const traces = [];
        const writable = new Set([0]);
        const viewer = new ViewerInventory(player, { onError: (message) => traces.push(`error:${message}`), onTrace: (message) => traces.push(message) });
        let scanner;
        const write = (index, item, isRestore = false) => {
            const isUiOwned = !writable.has(index);
            const stack = item ? toItemStack(item, { isUiOwned }) : undefined;
            const isWritten = scanner.writeSlot({ container, index, stack, isUiOwned, isRestore });
            if (isWritten) written.record({ index, item, isUiOwned, stack });
            return isWritten;
        };
        const host = {
            slotCount: 9,
            expected,
            viewer,
            container: () => container,
            readSlot: (index) => fromItemStack(container.getItem(index)),
            restoreSlot: (index, item) => write(index, item, true),
            isPlayerWritable: (index) => writable.has(index),
            emit: (interaction) => emitted.push(interaction),
            isClosed: () => false,
            close: () => undefined,
            reportError: (message) => traces.push(`error:${message}`),
            trace: (message) => traces.push(message),
        };
        scanner = new SurfaceScanner(host, { intervalTicks: 1, idleIntervalTicks: 1 });
        return { container, expected, emitted, traces, write, scanner };
    };

    const shulkerOf = () => {
        const stack = new ItemStack("minecraft:red_shulker_box");
        stack.shulkerContents = [new ItemStack("minecraft:diamond", 3)];
        return stack;
    };

    // Before the scan has read the take, a repaint must leave the emptied input alone.
    {
        const { container, expected, write } = makeScene();
        const shulker = shulkerOf();
        container.setItem(0, shulker);
        const shulkerView = fromItemStack(shulker);
        expected.record(0, shulkerView);

        container.setItem(0, undefined); // the player took it; no pass has read that yet
        const isWritten = write(0, shulkerView);
        check("a repaint before the scan does not put a taken shulker box back", !isWritten && container.getItem(0) === undefined, `written=${isWritten}`);
    }

    // Once a pass has read the change, the repaint goes through.
    {
        const { container, expected, write } = makeScene();
        const shulkerView = fromItemStack(shulkerOf());
        container.setItem(0, undefined);
        expected.record(0, null); // the scan has read the emptied slot
        const isWritten = write(0, shulkerView);
        check(
            "after the scan has read the change, a repaint writes the slot",
            isWritten && container.getItem(0)?.typeId === "minecraft:red_shulker_box",
            `written=${isWritten} item=${container.getItem(0)?.typeId}`,
        );
    }

    // A refused rendered copy in an input is still cleared by a real scan pass.
    {
        const { container, expected, emitted, scanner, traces } = makeScene();
        expected.record(0, null);
        container.setItem(0, toItemStack({ typeId: "minecraft:diamond", amount: 1 }, { isUiOwned: true }));
        const ms = scanner.measureCost(1);
        check(
            "a scan restores a refused rendered copy in an input",
            ms !== null && container.getItem(0) === undefined,
            `ms=${ms} item=${container.getItem(0)?.typeId} traces=${traces.join("|")}`,
        );
        check("and the refused copy fires no interaction", emitted.length === 0, JSON.stringify(emitted));
    }

    // A refused repaint must not become the "previous" item: the take conflicts with the new storage
    // item, keeps it, and takes the player's old copy back.
    {
        resetRuntime();
        const clock = createManualSchedulerHost();
        configureRuntime(clock);

        const oldItem = { typeId: "minecraft:red_shulker_box", amount: 1, name: "Old", native: { id: "old" } };
        const newItem = { typeId: "minecraft:red_shulker_box", amount: 1, name: "New", native: { id: "new" } };
        const storage = createMemoryStorage(1, [oldItem]);
        const host = createTestHost({ slotCount: 9 });
        const originalWrite = host.writeSlot;
        let isRefusing = false;
        host.writeSlot = (index, item) => (isRefusing && index === 0 ? false : originalWrite(index, item));

        const tick = signal(0);
        const conflicts = [];
        mount(
            () => [
                h(StorageSlots, { storage, index: 0, count: 1, onConflict: () => conflicts.push(1) }),
                h("slot", { index: 8, item: () => ({ typeId: "minecraft:paper", name: `t${tick.value}` }) }),
            ],
            host,
            { syncMount: true },
        );

        // Another viewer changes the storage; the player takes the input before the scan reads it.
        storage.silentSet(0, newItem);
        host.writeSlot(0, null);
        isRefusing = true;
        tick.value = 1;
        clock.runPending();

        // The scan now reads the take, so the next repaint would be allowed again.
        isRefusing = false;
        host.simulateTake(0);
        clock.runPending();

        check("a refused repaint still makes the take a conflict", conflicts.length === 1, `conflicts=${conflicts.join(",")}`);
        check("the new storage item stays", storage.get(0)?.name === "New", JSON.stringify(storage.get(0)));
        check("and the player's old copy is taken back", host.takenBack.map((item) => item.name).join(",") === "Old", JSON.stringify(host.takenBack));

        resetRuntime();
    }
};
