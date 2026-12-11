/**
 * `VirtualFormData`: the form builder, with `.open()` for a `VirtualContainer`.
 *
 * The builder is the same fluent facade as `ContainerFormData`; only the surface it opens on
 * differs. Buttons and display slots work unchanged; player-owned inputs and storage mirrors are
 * refused because a `/reload` would delete what they held.
 *
 * @example
 * new VirtualFormData(27)
 *     .title("§6Shop")
 *     .border({ typeId: "minecraft:gray_stained_glass_pane", name: " " })
 *     .button(11, { typeId: "minecraft:diamond", name: "§aBuy" }, (vigenersl) => buy(vigenersl))
 *     .open(player);
 */

import type { Player } from "@minecraft/server";
import {
    ContainerFormBuilder,
    type InputOptions,
    type SlotStorage,
    type StorageOptions,
} from "../core/index.js";
import {
    openVirtualContainer,
    type OpenVirtualOptions,
    type VirtualContainerSession,
} from "./openVirtual.js";

/** `openVirtualContainer` options, minus what the builder already holds. */
export type VirtualFormOpenOptions = Omit<OpenVirtualOptions, "size" | "title"> & {
    /** Overrides the title set with `.title()`. */
    title?: string;
};

/** A container form that opens on an engine virtual container. */
export class VirtualFormData extends ContainerFormBuilder {
    /**
     * Refused: a virtual container supports buttons only.
     *
     * @throws {RangeError} Always, naming the slot.
     */
    override input(index: number, _options: InputOptions = {}): this {
        throw new RangeError(
            `[ContainerUI] Virtual containers support buttons only; slot ${index} is an input. Use a ContainerFormData surface for player-owned items.`,
        );
    }

    /**
     * Refused: the builder cannot mirror a storage here; render `StorageSlots` with `openVirtualContainer`.
     *
     * @throws {RangeError} Always.
     */
    override storage(_storage: SlotStorage, _options: StorageOptions = {}): this {
        throw new RangeError(
            "[ContainerUI] VirtualFormData has no storage(); render StorageSlots with openVirtualContainer instead.",
        );
    }

    /**
     * Opens the form for `player`. Changes made to the builder after opening still apply.
     *
     * @param player The viewer.
     * @param options Title override and `openVirtualContainer` options.
     * @returns The session.
     */
    open(player: Player, options: VirtualFormOpenOptions = {}): VirtualContainerSession {
        const { title, ...rest } = options;

        const session = openVirtualContainer(player, () => this.build(), {
            ...rest,
            size: this.size,
            title: title ?? this.resolvedTitle,
        });

        this._watchClose(session.closed);
        return session;
    }
}
