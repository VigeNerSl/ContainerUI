# Item database

`ItemDatabase` is a keyed store for item stacks that do not belong to a block: a per-player bank, mail,
auction lots, a shop's stock. Each key holds a list of stacks, up to 256 slots, and is read and written
as a whole. It works on the stable API and uses the shared ContainerUI behaviour pack.

## Quick start

```js
import { ItemStack, world } from "@minecraft/server";
import { ItemDatabase } from "./ContainerUI/ContainerFormData.js";

const db = new ItemDatabase({ namespace: "shop" });

world.afterEvents.worldLoad.subscribe(async () => {
    if (!(await db.ready())) return;

    db.set("player_123", [new ItemStack("minecraft:diamond", 3)]);

    const items = db.get("player_123");
    console.warn(items?.[0]?.amount); // 3
});
```

The same class is exported by `VirtualFormData.js` for a pack on the virtual build. `namespace`
separates this database's keys from another database's; it is one to 32 lowercase letters, digits or
underscores.

## `ready()`

```ts
await db.ready();
```

`ready()` prepares the shared storage point once: it creates its ticking area, removes leftover
storage entities and resolves `true` when the database is usable. Call it before the first use.
Calling it many times is safe, and a failed attempt can be tried again. Until it resolves, `set`,
`get`, `delete` and `storage()` fail.

## `set`, `get`, `has`, `delete`, `keys`

| Member | Signature | Meaning |
| --- | --- | --- |
| `ready()` | `() => Promise<boolean>` | Prepares the storage point. |
| `set(key, items)` | `(key: string, items: readonly (ItemStack \| undefined)[]) => boolean` | Replaces a key's stacks. At most 256. Returns whether the write succeeded. |
| `get(key)` | `(key: string) => (ItemStack \| undefined)[] \| null` | Fresh copies in the saved length, or `null` when the key is missing, cannot be read, or a window's pending change cannot be written. |
| `has(key)` | `(key: string) => boolean` | Whether a key is saved. |
| `delete(key)` | `(key: string) => boolean` | Removes the key and its data. Returns whether it existed and was removed. |
| `keys()` | `() => string[]` | Every key in this namespace. |

- `set` writes at once. There is no cache and no write queue, so nothing sits unsaved when the world
  closes. In a 200-key probe on the test stand, a write took about 1 ms per key.
- `get` returns fresh copies. If the key has an open window with a change still waiting for its
  write, that change is written first, so a read after an edit sees the edit.
- `set` writes the whole list; an `undefined` entry is an empty slot. A list longer than 256 is
  refused and the key keeps what it held.
- `delete` also cancels a pending write and empties any open storage for the key.

### Namespace and key rules

| Name | Allowed | Check |
| --- | --- | --- |
| `namespace` | 1 to 32 lowercase letters, digits or underscores | A bad namespace throws `RangeError` in the constructor. |
| key | 1 to 64 lowercase letters, digits, underscores or hyphens | A bad key logs a warning: `get` and `storage` return `null`; `set`, `has` and `delete` return `false`. |

```js
new ItemDatabase({ namespace: "shop" });     // ok
new ItemDatabase({ namespace: "Shop" });     // RangeError

db.set("player_-4294967295", items);         // ok
db.set("player 1", items);                   // warned and refused
```

## `storage({ key, size })`

Opens a key as a `SlotStorage` for a window. `size` is 1 to 256. Every viewer of the key shares one
storage, so a change by one is seen by the others.

```js
const storage = db.storage({ key: "player_123", size: 27 });
```

It returns `null` when:

- the database is not ready;
- the key is invalid, or `size` is outside 1 to 256;
- the saved data exists but cannot be read (it never starts empty over data that failed to load);
- the key is already open with another size.

A key keeps the size it was first opened with until the world reloads, even after every viewer has
closed it. A window smaller than the saved data keeps the slots past its size and writes them back,
so it does not drop the rest of the key.

A window keeps its stacks in memory and writes the whole key **once per tick**, in a `system.run`.
Many edits in one tick cost one write. `get(key)` flushes a pending change first; `storage.flush()`
writes it now, and `storage.isDirty` says whether one is waiting.

### In a virtual window

```js
import { h, openVirtualContainer, StorageSlots } from "./ContainerUI/VirtualFormData.js";

const storage = db.storage({ key: "player_123", size: 27 });
if (storage) {
    openVirtualContainer(player, () => h(StorageSlots, { storage, index: 0, count: 27 }), {
        size: 27,
        title: "§6Bank",
    });
}
```

### In an entity menu

```js
import { h, openContainer, StorageSlots } from "./ContainerUI/ContainerFormData.js";

const storage = db.storage({ key: "player_123", size: 27 });
if (storage) {
    openContainer(player, () => h(StorageSlots, { storage, index: 0, count: 27 }), {
        size: 27,
        title: "§6Bank",
    });
}
```

For a key with more slots than the window holds, page the window; see the pager in
[Virtual containers](virtual-containers.md#drawing-the-window-yourself).

## How it works

Each key's stacks are the inventory of a hidden entity of type `containerui:database_storage`, saved
as a world structure at a storage point near the overworld ceiling, at x 8 and z 8. A read places the
structure back, reads the entity's inventory and removes the entity again. Because the slots hold
real `ItemStack`s, every item property stays with the item: nothing is serialised and rebuilt.

A dynamic property names each key's live structure. A write goes into a second structure first,
switches the property to it and only then deletes the old one, so a write that fails partway leaves
the old data readable. The `containerui:database_storage` entity comes from the shared behaviour
pack; install it
in the world as usual (see [Installation](../getting-started/installation.md#pack-assets)).

## What survives

Verified in game, these survive a save and a read: display name, lore, enchantments, durability,
dynamic properties, potion, book pages, bundle contents, shulker box contents, banner and tipped
arrow. Two players on one key are tested: no copies and no losses.

## Limits

- **256 slots per key.** `set` refuses a longer list, and `storage` refuses a `size` above 256.
- **One storage per namespace and key.** A key opened before with another size returns `null` until the
  world reloads.
- **`ready()` first.** `set`, `get`, `delete` and `storage` fail before it resolves.
- **The shared behaviour pack is required** for the `containerui:database_storage` entity.
- **Stable API.** The database itself needs no beta API; showing it in a virtual window still uses
  the beta virtual entry.
