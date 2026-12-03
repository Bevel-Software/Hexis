import type { ParkedResults } from '../modules/workspace/index.js';

/**
 * A stand-in for a suite that reads no saved result back: it answers a ref
 * and keeps nothing. A suite that checks what was saved, or for whom, hands
 * the service its own.
 */
export const fakeParkedResults: ParkedResults = () => ({
  write: async (text) => ({ ref: '__tmp__/tool-results/test.json', branch: 'main', bytes: Buffer.byteLength(text) }),
});
