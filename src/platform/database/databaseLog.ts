import { log } from "../../core/logging/logger.js";

/** Reports a database failure through the library logger. */
export const warn = (message: string): void => {
    log({ level: "warn", source: "storage", message });
};
