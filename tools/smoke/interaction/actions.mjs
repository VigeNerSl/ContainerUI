/** The gesture the tracker worked out for a take: drop, alt, quick move or click. */

import { item, probeOf } from "./world.mjs";

const emerald = (amount = 1) => item("minecraft:emerald", amount, "Buy");

/** The action and amount of the first interaction on a slot. */
const gestureOf = (world, index = 0) => {
    const interaction = world.emitted.find((entry) => entry.index === index);
    return { action: interaction?.action, amount: interaction?.amount };
};

export const checkActions = async ({ check, makeWorld }) => {
    console.log("\n  gesture actions\n");

    // Thrown on the ground: a drop, whether the whole stack or a part of it left.
    {
        const world = makeWorld({ surface: [emerald(5)], player: [null] });
        world.tracker.runPass();
        world.surface[0] = null;
        world.tracker.runPass();
        world.tracker.resolveFromGround(probeOf(emerald(5)));
        check("a whole stack thrown on the ground is a drop", gestureOf(world).action === "drop", JSON.stringify(world.emitted));
        check("and carries the amount that left", gestureOf(world).amount === 5, JSON.stringify(gestureOf(world)));
    }
    {
        const world = makeWorld({ surface: [emerald(5)], player: [null] });
        world.tracker.runPass();
        world.surface[0] = emerald(3); // 2 thrown with Ctrl+Q
        world.tracker.runPass();
        world.tracker.resolveFromGround(probeOf(emerald(2)));
        check("a part of the stack thrown on the ground is a drop too", gestureOf(world).action === "drop", JSON.stringify(world.emitted));
        check("and its amount tells it from the whole stack", gestureOf(world).amount === 2, JSON.stringify(gestureOf(world)));
    }

    // Found on the cursor: a full take is a click, a partial one an alt click.
    {
        const world = makeWorld({ surface: [emerald(5)], player: [null], reclaimsCursor: true });
        world.tracker.runPass();
        world.surface[0] = null;
        world.cursor = emerald(5);
        world.tracker.runPass();
        check("a whole stack on the cursor is a click", gestureOf(world).action === "click", JSON.stringify(world.emitted));
        check("with the amount that left", gestureOf(world).amount === 5, JSON.stringify(gestureOf(world)));
    }
    {
        const world = makeWorld({ surface: [emerald(5)], player: [null], reclaimsCursor: true });
        world.tracker.runPass();
        world.surface[0] = emerald(3);
        world.cursor = emerald(2);
        world.tracker.runPass();
        check("a part of the stack on the cursor is an alt click", gestureOf(world).action === "alt", JSON.stringify(world.emitted));
        check("with the part that left", gestureOf(world).amount === 2, JSON.stringify(gestureOf(world)));
    }

    // Put back where it came from: a full one is a click, a part of a larger stack an alt click.
    {
        const world = makeWorld({ surface: [emerald(5)], player: [null] });
        world.tracker.runPass();
        world.surface[0] = null;
        world.tracker.runPass();
        world.surface[0] = emerald(5);
        world.tracker.runPass();
        check("a whole stack put back is a click", gestureOf(world).action === "click", JSON.stringify(world.emitted));
        check("with the amount that left", gestureOf(world).amount === 5, JSON.stringify(gestureOf(world)));
    }
    {
        const world = makeWorld({ surface: [emerald(5)], player: [null] });
        world.tracker.runPass();
        world.surface[0] = emerald(3); // a partial take stays pending…
        world.tracker.runPass();
        world.surface[0] = null; // …then the rest goes…
        world.tracker.runPass();
        world.surface[0] = emerald(2); // …and the part comes back
        world.tracker.runPass();
        check("a part coming back is an alt click", gestureOf(world).action === "alt", JSON.stringify(world.emitted));
        check("with the part that left", gestureOf(world).amount === 2, JSON.stringify(gestureOf(world)));
    }

    // Moved to another slot of the menu: a full stack is a click, a part an alt click.
    {
        const world = makeWorld({ surface: [emerald(5), null], player: [null] });
        world.tracker.runPass();
        world.surface[0] = null;
        world.surface[1] = emerald(5);
        world.tracker.runPass();
        check("a whole stack dragged to another slot is a click", gestureOf(world).action === "click", JSON.stringify(world.emitted));
        check("with the amount that left", gestureOf(world).amount === 5, JSON.stringify(gestureOf(world)));
    }
    {
        const world = makeWorld({ surface: [emerald(5), null], player: [null] });
        world.tracker.runPass();
        world.surface[0] = emerald(3);
        world.surface[1] = emerald(2);
        world.tracker.runPass();
        check("a part dragged to another slot is an alt click", gestureOf(world).action === "alt", JSON.stringify(world.emitted));
        check("with the part that left", gestureOf(world).amount === 2, JSON.stringify(gestureOf(world)));
    }

    // Dropped into an input: a full stack is a click, a part an alt click.
    {
        const world = makeWorld({ surface: [emerald(5), null], player: [null], writable: [1] });
        world.tracker.runPass();
        world.surface[0] = null;
        world.surface[1] = emerald(5);
        world.tracker.runPass();
        check("a whole stack dropped into an input is a click", gestureOf(world).action === "click", JSON.stringify(world.emitted));
        check("with the amount that left", gestureOf(world).amount === 5, JSON.stringify(gestureOf(world)));
    }
    {
        const world = makeWorld({ surface: [emerald(5), null], player: [null], writable: [1] });
        world.tracker.runPass();
        world.surface[0] = emerald(3);
        world.surface[1] = emerald(2);
        world.tracker.runPass();
        check("a part dropped into an input is an alt click", gestureOf(world).action === "alt", JSON.stringify(world.emitted));
        check("with the part that left", gestureOf(world).amount === 2, JSON.stringify(gestureOf(world)));
    }

    // Landed in the inventory: a keyboard quick move, a touch tap is a click.
    {
        const world = makeWorld({ surface: [emerald(1)], player: [null] });
        world.tracker.runPass();
        world.surface[0] = null;
        world.player[0] = emerald(1);
        world.tracker.runPass();
        check("with a keyboard a take into the inventory is a quick move", gestureOf(world).action === "quickMove", JSON.stringify(world.emitted));
        check("with the amount that left", gestureOf(world).amount === 1, JSON.stringify(gestureOf(world)));
    }
    {
        const world = makeWorld({ surface: [emerald(1)], player: [null], touch: true });
        world.tracker.runPass();
        world.surface[0] = null;
        world.player[0] = emerald(1);
        world.tracker.runPass();
        check("with touch the same tap is a click", gestureOf(world).action === "click", JSON.stringify(world.emitted));
    }

    // Removed by the sweep: same distinction between a keyboard and touch.
    {
        const world = makeWorld({ surface: [emerald(1)], player: [null] });
        world.tracker.runPass();
        world.surface[0] = null;
        world.swept = [probeOf(emerald(1))];
        world.tracker.runPass();
        check("with a keyboard a swept copy is a quick move", gestureOf(world).action === "quickMove", JSON.stringify(world.emitted));
        check("with the amount that left", gestureOf(world).amount === 1, JSON.stringify(gestureOf(world)));
    }
    {
        const world = makeWorld({ surface: [emerald(1)], player: [null], touch: true });
        world.tracker.runPass();
        world.surface[0] = null;
        world.swept = [probeOf(emerald(1))];
        world.tracker.runPass();
        check("with touch a swept copy is a click", gestureOf(world).action === "click", JSON.stringify(world.emitted));
    }
    {
        const world = makeWorld({ surface: [emerald(5)], player: [null], touch: true });
        world.tracker.runPass();
        world.surface[0] = emerald(3);
        world.player[0] = emerald(2);
        world.tracker.runPass();
        check("with touch a part moved to the inventory is an alt click", gestureOf(world).action === "alt", JSON.stringify(world.emitted));
    }
};
