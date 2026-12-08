/**
 * What a client is shown of a tool description — the cut claude.ai makes and
 * the length a client counts — for a suite outside the tool registry that
 * checks its own tools' descriptions against them. They are the registry's
 * measures, not part of its entry: no other module's code needs them, so a
 * suite takes them from this fixture rather than widening the entry.
 */
export { CLIENT_SHORT_CUT, clientVisibleLength } from '../modules/tool-registry/description-length.js';

/**
 * The ways a description can tell its reader to call the guide's tool before
 * its own: the sentence every listed tool used to open with ("Call
 * `get_agent_guide` first and read the platform's guide before anything else
 * here."), the ordinary "First, call `get_agent_guide`", and the same order
 * in the handshake line's words.
 */
const GUIDE_ORDERS: readonly RegExp[] = [
  /get_agent_guide`?,? first/i,
  /\bfirst\b[^.]*\b(?:call|use)\s+`?get_agent_guide\b/i,
  /\bguide\b[^.]*\bbefore anything else\b/i,
  /\bbefore anything else\b[^.]*\bguide\b/i,
];

/**
 * Whether a tool description orders its reader to the guide first. A
 * description says what its own tool does and when to call it; when to read
 * the guide is said by the guide's own tool and by the handshake
 * instructions. The one wording of that rule, for every suite that holds its
 * tools' descriptions to it. Throws for a description that is not there.
 */
export function ordersTheGuideFirst(description: string | undefined): boolean {
  // A tool that is not served, or has no text, has nothing to judge: answering "no" for it would let a suite that
  // lost its tool pass. It fails here instead, whichever suite asked.
  if (!description) throw new Error('No description to judge: the tool is missing or has no text');
  return GUIDE_ORDERS.some((order) => order.test(description));
}
