# Virtual containers

A virtual container is a menu drawn on the engine's `VirtualContainer`: a chest screen the script
owns. There is no menu entity, no seat and no inventory key — the player gets the screen directly,
and the items in it are the script's. A block can use one to open its own inventory, or to keep a
second storage of its own.

This is **beta**. The virtual entry needs the `@minecraft/server` beta API and the world's *Beta
APIs* experiment, and Minecraft 1.26.70 or later. The entity entry stays on the stable API and never
imports this code.

## The three release builds

One source generates three builds. The shared packs keep the same UUIDs in all of them, so a world
installs exactly one.

| Build | Archive | Entry | Packs contain | API |
| --- | --- | --- | --- | --- |
| Entity | `ContainerUI-<version>.zip` / `.mcaddon` | `ContainerFormData.js` | the menu, block-storage and held-storage entities, the chest and touch layouts, the database storage entity and the flat glass | stable `@minecraft/server` |
| Virtual | `ContainerUI-<version>-Virtual.zip` / `.mcaddon` | `VirtualFormData.js` | the virtual storage entity, the virtual container screen, the database storage entity and the flat glass | beta |
| Full | `ContainerUI-<version>-Full.zip` / `.mcaddon` | both entries | both sets | beta for the virtual entry |

A `.zip` is for add-on authors: it holds the library modules reachable from that build's entry
files, `packs/ContainerUI_BP`, `packs/ContainerUI_RP` and an `INSTALL.txt`. A `.mcaddon` is for
players: it holds only the two packs.

Import the entry from a copied tree as `./ContainerUI/ContainerFormData.js` or
`./ContainerUI/VirtualFormData.js`. In a bundled project the same two entries are `"containerui"` and
`"containerui/virtual"`.

The manifest needs the shared behaviour pack, with the UUID every build uses:

```jsonc
"dependencies": [
    { "uuid": "2d2c35a3-017c-42cd-a910-9c64d55bcc25", "version": [1, 0, 0] },
    { "module_name": "@minecraft/server", "version": "beta" }
]
```

A pack that imports only `ContainerFormData.js` declares `@minecraft/server` `"2.9.0"` instead and
needs no experiment. A pack that imports `VirtualFormData.js` declares `"beta"`, sets
`min_engine_version` to `1.26.70` or later and needs *Beta APIs* enabled in the world.

## Quick start: the builder

`VirtualFormData` is the fluent builder. It has the same methods as `ContainerFormData` and opens on
a virtual container instead of a menu entity. Buttons and display slots work. Its `input` and
`storage` methods throw `RangeError`; to mirror a storage, render `StorageSlots` yourself with
`openVirtualContainer` (see [Drawing the window yourself](#drawing-the-window-yourself)).

```js
import { VirtualFormData } from "./ContainerUI/VirtualFormData.js";

new VirtualFormData(27)
    .title("§6Shop")
    .border({ typeId: "minecraft:gray_stained_glass_pane", name: " " })
    .button(11, { typeId: "minecraft:diamond", name: "§aBuy" }, (vigenersl) => vigenersl.close())
    .open(player);
```

`.open(player, options?)` returns a `VirtualContainerSession`: `surface`, `app`, `closed` and
`close()`. A `title` passed in `options` overrides the one set with `.title()`, and `.onClose()`
runs when the screen closes. Changes made to the builder after opening still apply, as they do on
`ContainerFormData`.

Call it from normal script execution, not from a `beforeEvents` handler: the engine refuses container
writes in that read-only window.

## Quick start: `openVirtualContainer`, `h()` and state

For a tree with state, render a component. `openVirtualContainer(player, element, options)` accepts an
element or a function returning one. `options` takes `size` (1 to 54), `title`, `onDiagnostic`,
`onMountEvent` and `onTrace`.

```js
import { h, openVirtualContainer, useState } from "./ContainerUI/VirtualFormData.js";

function Counter({ start }) {
    const [count, setCount] = useState(start);

    return [
        h("slot", { index: 4, item: { typeId: "minecraft:paper", name: `§7Clicks: §f${count}` } }),
        h("slot", {
            index: 13,
            item: { typeId: "minecraft:emerald", name: "§aClick me" },
            sound: "random.orb",
            onClick: () => setCount((value) => value + 1),
        }),
        h("slot", {
            index: 22,
            item: { typeId: "minecraft:barrier", name: "§cClose" },
            onClick: (vigenersl) => vigenersl.close(),
        }),
    ];
}

const session = openVirtualContainer(player, () => h(Counter, { start: 0 }), {
    size: 27,
    title: "§dCounter",
});
```

It throws `RangeError` for a size outside 1 to 54, and `Error` when the engine refuses the open at
once: another container screen is open, or the player is dead, sleeping or spectating. A player who
is still loading, or whose previous screen is still closing, is retried. If the retries run out,
nothing is thrown: the failure goes to `onDiagnostic` and `session.closed` resolves.

The shared layouts cover 1, 5, 9, 18, 27, 36, 45 and 54 slots.

## A block that opens its own inventory

`registerVirtualBlock` registers a custom block component; a player's click opens the block's own
inventory. The block JSON gives it a `minecraft:block_entity` container with
`show_ui_on_interaction: false`, so the game does not open the container itself.

The 26.70 changelog lists this field under the *Upcoming Creator Features* experiment. In our test on
1.26.70.3 it worked with only *Beta APIs* on; if the game opens its own chest screen instead, enable
that experiment too.

```json
{
    "format_version": "1.26.60",
    "minecraft:block": {
        "description": { "identifier": "myaddon:crate", "menu_category": { "category": "items" } },
        "components": {
            "minecraft:block_entity": {
                "container": {
                    "slot_count": 27,
                    "show_ui_on_interaction": false
                }
            },
            "myaddon:crate_ui": {},
            "minecraft:geometry": "minecraft:geometry.full_block",
            "minecraft:material_instances": { "*": { "texture": "planks" } },
            "minecraft:destructible_by_mining": { "seconds_to_destroy": 1 }
        }
    }
}
```

```js
import { system } from "@minecraft/server";
import { registerVirtualBlock } from "./ContainerUI/VirtualFormData.js";

system.beforeEvents.startup.subscribe((vigenersl) => {
    const { blockComponentRegistry } = vigenersl;

    registerVirtualBlock({
        registry: blockComponentRegistry,
        componentName: "myaddon:crate_ui",
        title: "§6Crate",
    });
});
```

The options are `registry`, `componentName`, `windowSize`, `title` and `render`. Without
`windowSize`, the window is the block inventory's size capped at 54. Without `render`, a plain
mirror of the storage is shown; if the inventory is larger than the window, opening returns `false`
and an error is logged.

`openVirtualBlock(player, block, options?)` does the same from your own code:

```js
openVirtualBlock(player, block, { title: "§6Remote crate" });
```

It returns `false` when the block has no inventory, the window is too small, or the engine refuses
the screen. The block's own inventory is the stored truth: one storage per position serves every
viewer, so two players cannot duplicate an item. The block is resolved again from its dimension,
position and type on every read, so a broken or replaced block reads as gone.

While somebody has the block open, later viewers join the same window: the `windowSize`, `title` and
`render` of the first open apply to all of them.

## A block with a bigger storage

`registerVirtualEntityBlock` gives a block a **second** storage: a point-sized
`containerui:virtual_storage` entity that holds up to 126 slots. The block JSON only lists the
component — it needs no `minecraft:block_entity`:

```json
{
    "format_version": "1.26.60",
    "minecraft:block": {
        "description": { "identifier": "myaddon:vault", "menu_category": { "category": "items" } },
        "components": {
            "myaddon:vault_ui": {},
            "minecraft:geometry": "minecraft:geometry.full_block",
            "minecraft:material_instances": { "*": { "texture": "planks" } },
            "minecraft:destructible_by_mining": { "seconds_to_destroy": 1 }
        }
    }
}
```

```js
// Inside system.beforeEvents.startup, as above. VaultWindow is the component shown below.
registerVirtualEntityBlock({
    registry: blockComponentRegistry,
    componentName: "myaddon:vault_ui",
    size: 126,
    windowSize: 54,
    title: "§6Vault",
    render: VaultWindow,
});
```

`size` is 1 to 126. `windowSize` defaults to `size` capped at 54. A storage larger than its window
needs a `render` function; without one, registration throws `RangeError`. The storage entity is
spawned on the tick after placement and found again by the block's position. Breaking the block closes
its
windows, drops the stacks at the block and removes the entity.

## Drawing the window yourself

`render` receives the whole window, `{ storage, player, size, windowSize, close }`:

| Field | Meaning |
| --- | --- |
| `storage` | The block's whole storage, shared by every viewer. |
| `player` | The viewer. |
| `size` | Storage slots. |
| `windowSize` | Window slots. |
| `close` | Closes **this player's** window. |

A title function receives the same fields without `close`. Without `render`, the window shows a plain
mirror of the first `min(windowSize, size)` slots.

When the storage holds more than the window, page it. This window shows 45 storage slots, then
Previous, Close and Next:

```js
import { system } from "@minecraft/server";
import { h, registerVirtualEntityBlock, StorageSlots, useState } from "./ContainerUI/VirtualFormData.js";

const PAGE_SLOTS = 45;

function VaultWindow({ storage, size, close }) {
    const [page, setPage] = useState(0);
    const pageCount = Math.ceil(size / PAGE_SLOTS);
    const from = page * PAGE_SLOTS;

    return [
        h(StorageSlots, { key: "storage", storage, from, count: Math.min(PAGE_SLOTS, size - from), index: 0 }),
        h("slot", {
            key: "previous",
            index: 45,
            item: { typeId: "minecraft:redstone", name: "§cPrevious page" },
            onClick: () => setPage((value) => Math.max(0, value - 1)),
        }),
        h("slot", {
            key: "close",
            index: 49,
            item: { typeId: "minecraft:barrier", name: "§cClose" },
            onClick: () => close(),
        }),
        h("slot", {
            key: "next",
            index: 53,
            item: { typeId: "minecraft:emerald", name: "§aNext page" },
            onClick: () => setPage((value) => Math.min(pageCount - 1, value + 1)),
        }),
    ];
}

system.beforeEvents.startup.subscribe((vigenersl) => {
    const { blockComponentRegistry } = vigenersl;

    registerVirtualEntityBlock({
        registry: blockComponentRegistry,
        componentName: "myaddon:vault_ui",
        size: 126,
        windowSize: 54,
        title: "§6Vault",
        render: VaultWindow,
    });
});
```

`StorageSlots` mirrors real items. Every viewer of a block shares one storage, so a change by one is
seen by the others; see [Storage and mirroring](storage-and-mirroring.md#storageslots).

## Limits and differences from the entity menu

- **A window holds 1 to 54 slots;** a larger size throws `RangeError`. The entity menu supports up
  to 126.
- **No menu entity, no seat and no inventory key.** The engine paints a chest screen straight from
  the `VirtualContainer` the script created.
- **Buttons and display slots work; plain player-owned inputs do not.** A tree that declares an
  input which is not a storage mirror throws `RangeError`, and `VirtualFormData.input()` and
  `.storage()` throw. A storage mirror is allowed when its source keeps the real item, such as a
  block's storage or an [item database](item-database.md) key.
- **The container's own slots are temporary.** What the player leaves in the container when it
  closes is returned to them. A reload deletes what a plain input held, which is why inputs are
  refused.
- **A block's own inventory is not a hopper container.** Verified in game: hoppers neither take
  from nor feed it. Its contents survive a restart, and breaking the block drops the items.
