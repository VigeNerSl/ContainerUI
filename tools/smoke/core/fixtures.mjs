/** Fixtures shared by the core suite's sections. */

/** Creates `freshRuntime`: a new runtime per scenario, with a manual clock and the errors it reported. */
export const freshRuntimeOf = ({ resetRuntime, createManualSchedulerHost, configureRuntime }) => (options = {}) => {
    resetRuntime();
    const clock = createManualSchedulerHost();
    const errors = [];
    const scheduler = configureRuntime(clock, { onError: (error) => errors.push(error.message), ...options });
    return { clock, scheduler, errors };
};

/** A storage entity whose container, like the engine's, hands out a copy on every read. */
export const storageEntity = (ItemStack, size) => {
    const slots = new Array(size).fill(undefined);
    // `typeId` and the rest throw on an empty slot, as the @minecraft/server API documents.
    const present = (index) => {
        if (!slots[index]) throw new Error("InvalidContainerSlotError");
        return slots[index];
    };
    const container = {
        size,
        isValid: true,
        getItem: (index) => slots[index]?.clone(),
        setItem: (index, stack) => {
            slots[index] = stack?.clone();
        },
        getSlot: (index) => ({
            get isValid() {
                return container.isValid;
            },
            hasItem: () => Boolean(slots[index]),
            get typeId() {
                return present(index).typeId;
            },
            get amount() {
                return present(index).amount;
            },
            get nameTag() {
                return present(index).nameTag;
            },
        }),
    };
    return {
        id: "storage-entity-1",
        isValid: true,
        slots,
        getComponent: (id) => (id === "minecraft:inventory" ? { container } : undefined),
        getDynamicProperty: () => undefined,
    };
};

/** A promise with its `resolve` and `reject` handed out. */
export const deferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((onResolve, onReject) => {
        resolve = onResolve;
        reject = onReject;
    });
    return { promise, resolve, reject };
};

/** Lets settled loads reach their components, then commits. */
export const settleLoads = async (clock) => {
    await Promise.resolve();
    await Promise.resolve();
    clock.runPending();
};

/** Whether a diagnostic is a render error mentioning `fragment`. */
export const isRenderError = (diagnostic, fragment) => diagnostic.kind === "render-error" && diagnostic.message.includes(fragment);

/** A container like the engine's: copies on read, and live slot handles that count their fetches. */
export const makeContainer = (size) => {
    const slots = new Array(size).fill(undefined);
    // `typeId` and the rest throw on an empty slot, as the @minecraft/server API documents.
    const present = (index) => {
        const stack = slots[index];
        if (!stack) throw new Error("InvalidContainerSlotError");
        return stack;
    };
    const container = {
        slots,
        size,
        isValid: true,
        /** Slot handles fetched, to show they are kept across passes. */
        getSlotCalls: 0,
        getItem: (index) => slots[index]?.clone(),
        setItem: (index, stack) => {
            slots[index] = stack?.clone();
        },
        addItem: (stack) => {
            const free = slots.findIndex((slot) => !slot);
            if (free === -1) return stack;
            slots[free] = stack.clone();
            return undefined;
        },
        clearAll: () => slots.fill(undefined),
        getSlot: (index) => {
            container.getSlotCalls++;
            return {
                get isValid() {
                    return container.isValid;
                },
                hasItem: () => slots[index] !== undefined,
                get typeId() {
                    return present(index).typeId;
                },
                get amount() {
                    return present(index).amount;
                },
                get nameTag() {
                    return present(index).nameTag;
                },
            };
        },
    };
    return container;
};

/**
 * A world whose dispenser places the loaded shulker above itself, filled from the item's data, and
 * whose placed shulker turns back into an item with what it holds. A shulker box refuses another.
 */
export const makeShulkerSceneOf = ({ ItemStack, world }) => () => {
    const blocks = new Map();
    const entities = new Map();
    const scene = { blocks, entities, loaded: null, dispenserAt: null };
    const shulkerContainer = (block) => {
        const slots = block.slots;
        return {
            isValid: true,
            size: 27,
            getItem: (index) => slots[index]?.clone(),
            setItem: (index, stack) => {
                if (stack?.typeId.endsWith("shulker_box")) throw new Error("ContainerRulesError: a shulker box cannot hold one");
                slots[index] = stack?.clone() ?? null;
            },
            clearAll: () => slots.fill(null),
        };
    };
    const dimension = {
        id: "overworld",
        heightRange: { min: 0, max: 320 },
        getEntities: ({ type } = {}) => [...entities.values()].filter((entity) => entity.isValid && (type === undefined || entity.typeId === type)),
        spawnItem: (stack) => {
            scene.dropped = [...(scene.dropped ?? []), stack];
        },
        getBlock: (position) => {
            const key = `${position.x},${position.y},${position.z}`;
            if (!blocks.has(key)) {
                const block = {
                    typeId: "minecraft:air",
                    isAir: true,
                    location: { ...position },
                    slots: new Array(27).fill(null),
                    setPermutation(permutation) {
                        block.typeId = permutation.type.id;
                        block.isAir = block.typeId === "minecraft:air";
                        if (block.typeId === "minecraft:dispenser") scene.dispenserAt = { ...position };
                        if (block.typeId === "minecraft:redstone_block" && scene.dispenserAt && scene.loaded) {
                            const above = dimension.getBlock({ ...scene.dispenserAt, y: scene.dispenserAt.y + 1 });
                            above.typeId = scene.loaded.typeId;
                            above.isAir = false;
                            above.slots = Array.from({ length: 27 }, (_unused, index) => scene.loaded.shulkerContents?.[index]?.clone() ?? null);
                        }
                    },
                    setType(typeId) {
                        block.typeId = typeId;
                        block.isAir = typeId === "minecraft:air";
                        block.slots = new Array(27).fill(null);
                    },
                    getComponent: () =>
                        block.typeId === "minecraft:dispenser"
                            ? { container: { size: 9, setItem: (_index, stack) => (scene.loaded = stack), clearAll: () => (scene.loaded = null) } }
                            : { container: shulkerContainer(block) },
                    getItemStack: (amount, withData) => {
                        const stack = new ItemStack(block.typeId, amount);
                        if (withData) stack.shulkerContents = block.slots.map((stored) => stored?.clone() ?? null);
                        return stack;
                    },
                };
                blocks.set(key, block);
            }
            return blocks.get(key);
        },
    };
    scene.dimension = dimension;
    // The scene is all in the overworld: the other dimensions are empty.
    world.getDimension = (id) => (id === "overworld" ? dimension : { ...dimension, id, getEntities: () => [] });
    world.getEntity = (id) => entities.get(id);
    return scene;
};
