import { randomUUID } from 'node:crypto';
import type { ParkPort } from '@bevel-software/platform-mcp-core';

/** The folder of an owner's tmp folder that saved tool results land in. */
const PARKED_RESULTS_DIR = 'tool-results';

/** Where one account's oversized tool results are saved. */
export type ParkedResults = (ownerId: string) => ParkPort;

/**
 * Tool results too large to answer inline (a `call_tool_chain` result, a
 * connected service's answer) are saved as staged files: among the caller's
 * own (see `workspace-tmp.ts`), read back with `read_file` through the
 * `__tmp__/…` ref. So a saved result is the caller's alone, and the hourly
 * sweep removes it, like every other staged file.
 *
 * `read_file` reads a file holding a NUL character as binary and answers a
 * notice instead of its text. A chain's JSON never holds one, but a connected
 * tool's plain text may, so a NUL is saved as the six characters JSON writes
 * it with (`\u0000`): the result stays readable, and nothing else in it moves.
 */
export function parkedResultsIn(workspace: {
  stageTmpFile(ownerId: string, relativePath: string, bytes: Uint8Array): Promise<string>;
}): ParkedResults {
  return (ownerId) => ({
    async write(text) {
      const bytes = Buffer.from(text.replaceAll('\0', '\\u0000'), 'utf8');
      const ref = await workspace.stageTmpFile(ownerId, `${PARKED_RESULTS_DIR}/${randomUUID()}.json`, bytes);
      return { ref, bytes: bytes.byteLength };
    },
  });
}
