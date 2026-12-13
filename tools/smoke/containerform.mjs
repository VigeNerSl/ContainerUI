/** Checks that the fluent builder produces an ordinary element tree, mounted against a test host. */

import { runSuite } from "./harness.mjs";

const pane = { typeId: "minecraft:gray_stained_glass_pane", name: " " };

/** Runs `create` and returns what it threw, or `null`. */
const thrownBy = (create) => {
    try {
        create();
        return null;
    } catch (error) {
        return error;
    }
};

await runSuite({ label: "builder", passed: "fluent builder ok", crashed: "builder smoke failed" }, async ({ check, load }) => {
    const { ContainerFormBuilder, createManualSchedulerHost, configureRuntime, createMemoryStorage, createTestHost, mount, signal, h, StorageView } = await load("core/index.js");

    configureRuntime(createManualSchedulerHost());

    /** Mounts a builder's tree and returns the host, so writes can be inspected. */
    const render = (builder) => {
        const host = createTestHost({ slotCount: builder.size });
        const app = mount(() => builder.build(), host);
        return { host, app };
    };

    console.log("\n  fluent builder\n");

    // The tree it produces is an ordinary tree.
    {
        const clicks = [];
        const builder = new ContainerFormBuilder(27)
            .title("§6Shop")
            .border(pane)
            .button(11, { typeId: "minecraft:diamond", name: "Buy" }, (event) => clicks.push(event.index));

        const { host, app } = render(builder);

        check("the title is carried", builder.resolvedTitle === "§6Shop");
        check("the border is painted", host.readSlot(0)?.typeId === "minecraft:gray_stained_glass_pane");
        check("the button is painted", host.readSlot(11)?.name === "Buy");
        check("the middle is left empty", host.readSlot(13) === null);

        host.clearHistory();
        host.simulateTake(11);
        app.flush();
        check("a click reaches the handler", clicks.length === 1, `clicks=${clicks.length}`);
        check("the button is restored", host.readSlot(11)?.typeId === "minecraft:diamond");
        app.unmount();
    }

    // A function item stays on the fine-grained path.
    {
        const coins = signal(10);
        const builder = new ContainerFormBuilder(27).slot(4, () => ({ typeId: "minecraft:paper", name: `Coins: ${coins.value}` }));
        const { host, app } = render(builder);

        check("a function item renders", host.readSlot(4)?.name === "Coins: 10");

        host.clearHistory();
        coins.value = 25;
        app.flush();
        check("changing the signal repaints the slot", host.readSlot(4)?.name === "Coins: 25");
        check("and costs exactly one write", host.writes.length === 1, `writes=${host.writes.length}`);
        app.unmount();
    }

    // Declared slots win over fill and border.
    {
        const builder = new ContainerFormBuilder(27)
            .button(4, { typeId: "minecraft:emerald", name: "Keep me" })
            .reserve(5)
            .fill(pane);
        const { host, app } = render(builder);

        check("fill does not paint over a declared slot", host.readSlot(4)?.name === "Keep me");
        check("a reserved slot stays empty", host.readSlot(5) === null);
        check("fill covers the rest", host.readSlot(6)?.typeId === "minecraft:gray_stained_glass_pane");
        app.unmount();
    }

    // Patterns, and their two failures.
    {
        const builder = new ContainerFormBuilder(27).pattern(["#########", "#       #", "#########"], { "#": pane });
        const { host, app } = render(builder);

        check("a pattern paints its perimeter", host.readSlot(0) !== null && host.readSlot(26) !== null);
        check("a pattern leaves spaces alone", host.readSlot(10) === null);
        // 9 + 2 + 9: the middle row contributes only its edges.
        check("a pattern claims the right count", builder.claimedIndices.length === 20, `claimed=${builder.claimedIndices.length}`);
        app.unmount();

        const overWide = thrownBy(() => new ContainerFormBuilder(27).pattern(["##########"], { "#": pane }));
        check("an over-wide row throws instead of truncating", overWide instanceof RangeError, String(overWide));

        const unmapped = thrownBy(() => new ContainerFormBuilder(27).pattern(["#X#"], { "#": pane }));
        check("an unmapped character throws", unmapped instanceof RangeError, String(unmapped));
    }

    // rect, and an out-of-range index.
    {
        const builder = new ContainerFormBuilder(27).rect({ from: [1, 1], to: [3, 1] }, pane);
        const { host, app } = render(builder);
        check("rect fills the inclusive range", host.readSlot(10) !== null && host.readSlot(12) !== null);
        check("rect stops at the edge", host.readSlot(13) === null);
        app.unmount();

        const outOfRange = thrownBy(() => new ContainerFormBuilder(27).slot(27, pane));
        check("an out-of-range slot throws", outOfRange instanceof RangeError, String(outOfRange));
    }

    // A mirrored storage is real access, and fill respects its range.
    {
        const storage = createMemoryStorage(5, [{ typeId: "minecraft:iron_ingot", amount: 3 }]);
        const builder = new ContainerFormBuilder(27).storage(storage).fill(pane);
        const { host, app } = render(builder);

        check("the storage is mirrored from the first free slot", host.readSlot(0)?.typeId === "minecraft:iron_ingot");
        check("fill does not paint over the mirrored range", host.readSlot(4) === null);
        check("fill covers past the range", host.readSlot(5)?.typeId === "minecraft:gray_stained_glass_pane");

        host.clearHistory();
        storage.set(1, { typeId: "minecraft:gold_ingot", amount: 1 });
        app.flush();
        check("a storage write repaints the mirror", host.readSlot(1)?.typeId === "minecraft:gold_ingot");
        app.unmount();

        // The mirror is contiguous from the first free slot: a claimed slot inside its range throws
        // instead of being replaced by a storage slot.
        const close = { typeId: "minecraft:barrier", name: "Close" };
        const overrun = thrownBy(() => new ContainerFormBuilder(27).button(5, close, () => undefined).storage(createMemoryStorage(9)));
        check("a mirror over a claimed slot throws", overrun instanceof RangeError && String(overrun).includes("slot 5"), String(overrun));
        const clear = thrownBy(() => new ContainerFormBuilder(27).button(5, close, () => undefined).storage(createMemoryStorage(9), { count: 5 }));
        check("a mirror that stops before it does not", clear === null, String(clear));
    }

    // Changing the builder after mounting still takes effect, because build() runs again.
    {
        const builder = new ContainerFormBuilder(27).slot(0, pane);
        const { host, app } = render(builder);
        check("the first slot is painted", host.readSlot(0) !== null);

        builder.slot(1, { typeId: "minecraft:apple" });
        app.flush();
        check("a slot added after mount appears on the next commit", host.readSlot(1)?.typeId === "minecraft:apple");
        app.unmount();
    }

    // A button takes one handler per gesture, and a gesture without one falls back to onClick.
    console.log("\n  button gestures\n");
    {
        const calls = [];
        const builder = new ContainerFormBuilder(27).button(
            11,
            { typeId: "minecraft:diamond", name: "Buy" },
            {
                onClick: () => calls.push("click"),
                onDrop: () => calls.push("drop"),
                onAltClick: () => calls.push("alt"),
                onQuickMove: () => calls.push("quickMove"),
            },
            "random.orb",
        );
        const { host, app } = render(builder);
        host.clearHistory();

        host.simulateGesture({ index: 11, action: "drop" });
        app.flush();
        check("a drop reaches onDrop", calls.join(",") === "drop", JSON.stringify(calls));
        check("the button is put back after a drop", host.readSlot(11)?.typeId === "minecraft:diamond");
        check("its sound plays once", host.sounds.join(",") === "random.orb", JSON.stringify(host.sounds));

        host.simulateGesture({ index: 11, action: "alt" });
        app.flush();
        check("an alt click reaches onAltClick", calls.join(",") === "drop,alt", JSON.stringify(calls));

        host.simulateGesture({ index: 11, action: "quickMove" });
        app.flush();
        check("a quick move reaches onQuickMove", calls.join(",") === "drop,alt,quickMove", JSON.stringify(calls));

        host.simulateTake(11);
        app.flush();
        check("a plain take still reaches onClick", calls.join(",") === "drop,alt,quickMove,click", JSON.stringify(calls));
        app.unmount();
    }
    {
        // Only onDrop is declared: an alt click and a click have no handler of their own.
        const calls = [];
        const builder = new ContainerFormBuilder(27).button(12, { typeId: "minecraft:emerald", name: "Sell" }, { onDrop: () => calls.push("drop") }, "random.orb");
        const { host, app } = render(builder);
        host.clearHistory();

        host.simulateGesture({ index: 12, action: "alt" });
        app.flush();
        check("a gesture with no handler and no onClick does nothing", calls.length === 0 && host.sounds.length === 0, JSON.stringify({ calls, sounds: host.sounds }));
        check("and its item is still put back", host.readSlot(12)?.typeId === "minecraft:emerald");

        host.simulateGesture({ index: 12, action: "drop" });
        app.flush();
        check("the declared gesture runs", calls.join(",") === "drop", JSON.stringify(calls));
        check("and only then does the sound play", host.sounds.join(",") === "random.orb", JSON.stringify(host.sounds));
        app.unmount();
    }
    {
        // A button with onClick and no onAltClick sends an alt click to onClick.
        const calls = [];
        const builder = new ContainerFormBuilder(27).button(13, { typeId: "minecraft:paper", name: "Info" }, { onClick: () => calls.push("click") });
        const { host, app } = render(builder);
        host.clearHistory();

        host.simulateGesture({ index: 13, action: "alt", amount: 3 });
        app.flush();
        check("an unhandled gesture falls back to onClick", calls.join(",") === "click", JSON.stringify(calls));
        app.unmount();
    }
    {
        // The event carries the gesture and how many items moved.
        let seen = null;
        const builder = new ContainerFormBuilder(27).button(14, { typeId: "minecraft:diamond", name: "Buy" }, {
            onDrop: (vigenersl) => {
                const { action, amount } = vigenersl;
                seen = { action, amount };
            },
        });
        const { host, app } = render(builder);
        host.clearHistory();

        host.simulateGesture({ index: 14, action: "drop", amount: 3 });
        app.flush();
        check("the event names the gesture", seen?.action === "drop", JSON.stringify(seen));
        check("and how many items it moved", seen?.amount === 3, JSON.stringify(seen));
        app.unmount();
    }

    // A StorageView passes the SlotEvent after its own index and shown item.
    console.log("\n  StorageView gestures\n");
    {
        const calls = [];
        const storage = createMemoryStorage(1, [{ typeId: "minecraft:diamond", name: "Lot" }]);
        const host = createTestHost({ slotCount: 9 });
        const app = mount(
            () =>
                h(StorageView, {
                    storage,
                    onSlotClick: (storageIndex, item, vigenersl) => {
                        const { action, amount } = vigenersl;
                        calls.push({ storageIndex, name: item?.name, action, amount });
                    },
                }),
            host,
        );

        host.simulateGesture({ index: 0, action: "drop", amount: 2 });
        app.flush();
        check(
            "StorageView passes a drop to onSlotClick",
            calls[0]?.storageIndex === 0 && calls[0]?.name === "Lot" && calls[0]?.action === "drop" && calls[0]?.amount === 2,
            JSON.stringify(calls),
        );

        host.simulateGesture({ index: 0, action: "click" });
        app.flush();
        check("StorageView passes a plain click to onSlotClick", calls[1]?.action === "click", JSON.stringify(calls));
        app.unmount();
    }
});
