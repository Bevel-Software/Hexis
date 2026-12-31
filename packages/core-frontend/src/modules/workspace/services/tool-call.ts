import { authFetch } from '../../../lib/api';

/**
 * One tool call to the hosted MCP server with the person's session: what an
 * HTML page's tools and the app's own upload both run. `page`: the
 * knowledge-base path of the page the call comes from, for the Audit log;
 * absent for the app's own calls.
 */

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** A refusal of the tool, or of the server, in its own words. */
export class ToolCallError extends Error {
  /** The HTTP status of an answer the server itself refused (not signed in, an error of its own); none for a tool's refusal. */
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
    this.name = 'ToolCallError';
  }
}

/** One MCP `CallToolResult`, as much of it as is read. */
interface CallToolResult {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: unknown;
}

interface RpcMessage {
  id?: unknown;
  result?: unknown;
  error?: { message?: unknown };
}

let seq = 0;

/**
 * `tools/call`, answered as the caller reads it: the tool's structured content
 * when it has some, else its text, parsed when it is JSON. A tool that answers
 * with an error, or a request the server refuses, rejects with its message.
 */
export async function callToolOverMcp(
  fetchImpl: Fetch,
  name: string,
  args: Record<string, unknown>,
  page?: string,
): Promise<unknown> {
  seq += 1;
  const id = seq;
  const res = await fetchImpl('/api/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(page ? { 'X-Bevel-Page': encodeURIComponent(page) } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
  });
  const messages = await readMessages(res);
  const answer = messages.find((m) => m.id === id) ?? messages[0];
  const refused = res.ok ? undefined : res.status;
  if (!answer) throw new ToolCallError(`The tool server answered HTTP ${res.status} with nothing to read.`, refused);
  if (answer.error) throw new ToolCallError(String(answer.error.message ?? 'The tool server refused the call.'), refused);
  return resultOf(answer.result as CallToolResult | undefined);
}

/** A tool, called as the person signed in to the app. */
export const callToolAsMe = (name: string, args: Record<string, unknown>): Promise<unknown> => callToolOverMcp(authFetch, name, args);

/** The JSON-RPC messages in a response, whether it came back as one JSON body or as a stream of events. */
async function readMessages(res: Response): Promise<RpcMessage[]> {
  const text = await res.text();
  if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
    return text
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .flatMap((line) => {
        try {
          return [JSON.parse(line.slice('data:'.length)) as RpcMessage];
        } catch {
          return [];
        }
      });
  }
  try {
    return [JSON.parse(text) as RpcMessage];
  } catch {
    return [];
  }
}

/** A tool result as the caller reads it. */
function resultOf(result: CallToolResult | undefined): unknown {
  const text = (result?.content ?? [])
    .filter((c) => c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text!)
    .join('\n');
  if (result?.isError) throw new ToolCallError(text || 'The tool failed.');
  if (result?.structuredContent !== undefined) return result.structuredContent;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
