/**
 * How a client measures a tool description, for a module's suite that pins
 * its own descriptions to the limits every description is held to: the
 * length a client is handed (`clientVisibleLength`) and the shorter cut one
 * client makes (`CLIENT_SHORT_CUT`). They are a measure, not a contract, so
 * the tool-registry entry does not carry them (it carries the cap,
 * `TOOL_DESCRIPTION_CAP`, which modules read). A suite outside tool-registry
 * takes them from HERE, as it takes the disk from `real-disk.ts`.
 */
export { CLIENT_SHORT_CUT, clientVisibleLength } from '../modules/tool-registry/description-length.js';
