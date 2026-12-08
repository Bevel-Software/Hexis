import type {
  IToolRegistry,
  ToolListProvider,
  ToolManualContext,
  ToolProvider,
  UtcpTool,
} from './tool.contract.js';

/**
 * The tool catalog. Modules call `registerExternalTool` / `registerInternalTool`
 * (both, for a `both` tool) with a self-describing UTCP `Tool` def, or a
 * `ToolProvider` callable for a tool whose def is built lazily at list time. The
 * catalog only aggregates and lists them — the two manual endpoints serialize
 * each list per request. Insertion order is preserved (static tools first, then
 * provider-built ones); a duplicate static name within a surface throws.
 *
 * A tool is listed with the description its module registered, unchanged: a
 * description says what its own tool does and when to call it. When to read
 * the platform's guide is said by the guide's own tool (`get_agent_guide`)
 * and by the handshake instructions, not by every other tool.
 */
export class ToolRegistry implements IToolRegistry {
  private readonly external = new Map<string, UtcpTool>();
  private readonly internal = new Map<string, UtcpTool>();
  private readonly externalProviders: ToolProvider[] = [];
  private readonly internalProviders: ToolProvider[] = [];
  private readonly internalListProviders: ToolListProvider[] = [];

  registerExternalTool(tool: UtcpTool | ToolProvider): void {
    if (typeof tool === 'function') this.externalProviders.push(tool);
    else this.add(this.external, tool, 'external');
  }

  registerInternalTool(tool: UtcpTool | ToolProvider): void {
    if (typeof tool === 'function') this.internalProviders.push(tool);
    else this.add(this.internal, tool, 'internal');
  }

  registerInternalTools(provider: ToolListProvider): void {
    this.internalListProviders.push(provider);
  }

  async listExternal(ctx: ToolManualContext = {}): Promise<UtcpTool[]> {
    const dynamic = await Promise.all(this.externalProviders.map((p) => p(ctx)));
    return [...this.external.values(), ...dynamic].map(listed);
  }

  async listInternal(ctx: ToolManualContext = {}): Promise<UtcpTool[]> {
    const dynamic = await Promise.all(this.internalProviders.map((p) => p(ctx)));
    const lists = await Promise.all(this.internalListProviders.map((p) => p(ctx)));
    return [...this.internal.values(), ...dynamic, ...lists.flat()].map(listed);
  }

  private add(into: Map<string, UtcpTool>, tool: UtcpTool, surface: string): void {
    if (into.has(tool.name)) {
      throw new Error(`Duplicate ${surface} tool name: "${tool.name}"`);
    }
    into.set(tool.name, tool);
  }
}

/**
 * A tool as a listing hands it out: a deep copy of its own, nested data
 * (`tags`, `inputs`, `outputs`, `tool_call_template`) included. A caller joins
 * things onto what it is given (a tag, a prefix on the description, a schema
 * property), per request and per surface; done to the registered object, or
 * to one a provider hands out again, that would show in every later listing
 * and on the other surface too. A tool def is plain data, so it clones whole.
 */
function listed(tool: UtcpTool): UtcpTool {
  return structuredClone(tool);
}
