/**
 * The beta virtual-container backend: the same components, hooks and JSX rendered onto an engine
 * `VirtualContainer` instead of the entity surface. Buttons and storage mirrors work; plain inputs are refused.
 *
 * This entry needs the `@minecraft/server` beta API; the main entry stays on the stable API and
 * never imports this folder.
 *
 * @packageDocumentation
 */

export {
    openVirtualContainer,
    type OpenVirtualOptions,
    type VirtualContainerSession,
} from "./openVirtual.js";
export {
    openVirtualBlock,
    registerVirtualBlock,
    type RegisterVirtualBlockOptions,
    type VirtualBlockOptions,
} from "./virtualBlock.js";
export {
    registerVirtualEntityBlock,
    type RegisterVirtualEntityBlockOptions,
} from "./virtualEntityBlock.js";
export type {
    VirtualStorageContext,
    VirtualStorageOptions,
    VirtualStorageTitleContext,
} from "./virtualStorageWindow.js";
export { VirtualHost, type VirtualHostOptions } from "./virtualHost.js";
export type { VirtualOpenFailure } from "./openErrors.js";
export { VirtualFormData, type VirtualFormOpenOptions } from "./openForm.js";
export type {
    VirtualContainer,
    VirtualContainerAfterEvents,
    VirtualContainerCloseAfterEvent,
    VirtualContainerCloseReason,
    VirtualContainerItemChangeAfterEvent,
    VirtualContainerOpenErrorReason,
} from "./virtualTypes.js";
