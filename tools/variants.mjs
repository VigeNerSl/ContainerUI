/**
 * The three builds generated from one source. Each names the entry modules a release carries, which
 * pack content it generates and how its archives are named. The pack UUIDs never change, so a world
 * installs exactly one build and every add-on keeps the same dependency.
 */

export const VARIANTS = {
    entity: {
        key: "entity",
        label: "Entity",
        entries: ["ContainerFormData.js", "jsx-runtime.js"],
        hasEntities: true,
        hasChestScreen: true,
        hasVirtualScreen: false,
        releaseSuffix: "",
        packNameSuffix: " §8(Entity)",
        behaviourDescription:
            "§7The Entity build of ContainerUI: the menu and storage entities and the flat glass blocks. No scripts.",
        resourceDescription:
            "§7The Entity build of ContainerUI: the chest, pocket and touch container layouts and the flat glass textures.",
        settingsSummary: "§7The menu and storage entities and the flat glass blocks of the Entity build.",
    },
    virtual: {
        key: "virtual",
        label: "Virtual",
        entries: ["VirtualFormData.js", "jsx-runtime.js"],
        hasEntities: false,
        hasChestScreen: false,
        hasVirtualScreen: true,
        releaseSuffix: "-Virtual",
        packNameSuffix: " §8(Virtual)",
        behaviourDescription:
            "§7The Virtual build of ContainerUI: the virtual storage entity and the flat glass blocks. No scripts.",
        resourceDescription:
            "§7The Virtual build of ContainerUI: the virtual container screen and the flat glass textures.",
        settingsSummary: "§7The flat glass blocks, the virtual storage entity and the virtual container screen of the Virtual build.",
    },
    full: {
        key: "full",
        label: "Full",
        entries: ["ContainerFormData.js", "VirtualFormData.js", "jsx-runtime.js"],
        hasEntities: true,
        hasChestScreen: true,
        hasVirtualScreen: true,
        releaseSuffix: "-Full",
        packNameSuffix: "",
        behaviourDescription:
            "§7Shared by every add-on built on ContainerUI: the menu and storage entities and the flat glass blocks. No scripts.",
        resourceDescription:
            "§7Shared by every add-on built on ContainerUI: the container screen layouts, hover text on touch and the flat glass textures.",
        settingsSummary:
            "§7The menu and storage entities, the screen layouts and the flat glass blocks every ContainerUI add-on shares.",
    },
};

export const DEFAULT_VARIANT = "full";
