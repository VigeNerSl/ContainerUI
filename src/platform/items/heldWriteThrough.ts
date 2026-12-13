/**
 * The write-through of a storage opened by click, shared by the entity surface and the beta virtual
 * surface: what each pass compares against the last write, what a refused item does, and what a
 * source that is gone does to the screen. The screen itself belongs to the session; this only keeps
 * the last written state and asks the session to read, clear and give back.
 */

import type { ItemStack, Player } from "@minecraft/server";
import { log } from "../../core/logging/logger.js";
import { addedPart, isUnchanged, signatureOf } from "./heldCompare.js";
import type { HeldReport, HeldSource, HeldWriteResult } from "./heldStorage.js";

/** What a pass of the write-through did; `gone` is a screen no longer there to read. */
export type HeldSyncOutcome = "unchanged" | "written" | "retry" | "lost" | "gone";

/** A source that is gone, and what the session must undo for it. */
export interface HeldSourceLost {
    /** The owner, still in the world when the write threw. */
    readonly owner: Player;
    /** Whether the owner died with the screen open. */
    readonly isDeath: boolean;
    readonly error: unknown;
}

/** What a write-through reads from, and asks of, its session. */
export interface HeldWriteThroughOptions {
    /** The storage the screen mirrors. */
    readonly source: HeldSource;
    readonly report: HeldReport;
    /** The owner, or `undefined` once they left: a write waits for them. */
    readonly ownerOf: () => Player | undefined;
    /** The screen's slots, or `null` once the screen is gone. */
    readonly readStacks: () => (ItemStack | undefined)[] | null;
    /** Empties a refused slot, or the whole screen for `undefined`. */
    readonly clearScreen: (index: number | undefined) => void;
    /** Takes a stack from the screen: the owner's inventory first, then their feet. */
    readonly giveBack: (owner: Player, stack: ItemStack) => void;
    /** The source is gone: the screen is thrown away, the source released, and the open ends. */
    readonly onLostSource: (lost: HeldSourceLost) => void;
    /** Whether the close is the owner's death, for the lost-source record. */
    readonly isDeath: () => boolean;
    /** Reports the slots a source refused. */
    readonly onRefused: (refused: readonly number[]) => void;
}

/** Writes a screen into its source, slot by slot, as the owner changes it. */
export class HeldWriteThrough {
    readonly #options: HeldWriteThroughOptions;
    #written: (ItemStack | undefined)[] = [];
    #signatures: (string | undefined)[] = [];

    constructor(options: HeldWriteThroughOptions) {
        this.#options = options;
    }

    /** What the source holds as of the last write, slot by slot. */
    get written(): readonly (ItemStack | undefined)[] {
        return this.#written;
    }

    /** What the source now holds, slot by slot. */
    remember(stacks: (ItemStack | undefined)[]): void {
        this.#written = stacks;
        this.#signatures = stacks.map(signatureOf);
    }

    /**
     * Writes what the owner changed into the source. Items the source refuses go back to the owner;
     * a source that is gone ends the open.
     *
     * @param isClosing The close writes every slot once more when one holds a non-stackable item:
     * data no script reads can differ between two of them.
     * @param stacks The close event's contents, when the screen is already gone; else the screen is
     * read.
     */
    sync({ isClosing, stacks }: { isClosing: boolean; stacks?: readonly (ItemStack | undefined)[] | undefined }): HeldSyncOutcome {
        const owner = this.#options.ownerOf();
        if (!owner) return "retry";
        const current = stacks ? [...stacks] : this.#options.readStacks();
        if (!current) return "gone";
        const isForced = isClosing && [...current, ...this.#written].some((stack) => stack !== undefined && !stack.isStackable);
        const changed = current.flatMap((stack, index) =>
            !isForced && isUnchanged({ current: stack, written: this.#written[index], signature: this.#signatures[index] }) ? [] : [index],
        );
        if (changed.length === 0) return "unchanged";
        let result: HeldWriteResult | undefined;
        try {
            result = this.#options.source.write({ player: owner, stacks: current, changed, report: this.#options.report });
        } catch (error) {
            this.#endOnLostSource({ owner, stacks: current, changed, error });
            return "lost";
        }
        if (!result) return "retry";
        const refused = result.refused ?? [];
        refused.forEach((index) => {
            const stack = current[index];
            if (!stack) return;
            this.#options.clearScreen(index);
            current[index] = undefined;
            this.#options.giveBack(owner, stack);
        });
        if (refused.length > 0) this.#options.onRefused(refused);
        this.remember(current);
        return "written";
    }

    /**
     * The source is gone, and with it what it held as last written: what the owner put in since goes
     * back to them, the screen is thrown away, and the open ends.
     */
    #endOnLostSource({ owner, stacks, changed, error }: { owner: Player; stacks: (ItemStack | undefined)[]; changed: readonly number[]; error: unknown }): void {
        const isDeath = this.#options.isDeath();
        log({ level: isDeath ? "info" : "warn", source: "storage", message: `held-write-failed kind=${this.#options.source.kind} error=${String(error)}` });
        this.#options.clearScreen(undefined);
        changed.forEach((index) => {
            const added = addedPart({ current: stacks[index], written: this.#written[index], signature: this.#signatures[index] });
            if (added) this.#options.giveBack(owner, added);
        });
        this.#options.onLostSource({ owner, isDeath, error });
    }
}
