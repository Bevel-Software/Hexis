/** The effect hints a listed tool carries (`annotations`), each one said outright. */
export interface EffectHints {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  openWorldHint: boolean;
}

/**
 * The effect hints of a listed tool, every one an explicit boolean rather than
 * left to MCP's defaults: OpenAI's plugin review asks for all three on every
 * tool, Anthropic's connector review for `destructiveHint` on every writer, and
 * Microsoft's connector review for `readOnlyHint`.
 *
 * - `readOnlyHint` is the tool's established read-only hint (see
 *   `ProxiedTool.readOnly`).
 * - `destructiveHint` is true for every tool that is not read-only: the
 *   platform does not know which writes only add, so a writer keeps MCP's
 *   default for one.
 * - `openWorldHint` is false only where the platform knows the effects stay
 *   inside the workspace: one of its own tools that only reads. One of its
 *   writers may message people or start a workflow, and a tool from anywhere
 *   else (a `.tool` manual, a plugin's MCP server) may reach anything, so both
 *   keep MCP's default, true.
 *
 * `platformOwn`: whether the platform declared this tool's effects itself (its
 * own tools and the code-mode meta-tools), rather than relaying someone else's.
 */
export function effectHints(readOnly: boolean, platformOwn: boolean): EffectHints {
  return { readOnlyHint: readOnly, destructiveHint: !readOnly, openWorldHint: !(platformOwn && readOnly) };
}
