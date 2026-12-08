import { describe, expect, it } from 'vitest';
import { dispositionFilename } from '../content-disposition.js';

/**
 * The one reader of `Content-Disposition`, in the reading a RESPONSE is given
 * (`extended`): the `filename*` is the name wherever it stands, and the plain
 * `filename` only when there is no other. The default reading, an upload's,
 * is pinned through the upload route in `agent-uploads.test.ts`.
 */
describe('dispositionFilename, as a response is read', () => {
  it('takes the extended name, whichever of the two forms comes first', () => {
    expect(dispositionFilename(`attachment; filename="resume_.md"; filename*=UTF-8''r%C3%A9sum%C3%A9.md`, 'extended')).toBe('résumé.md');
    expect(dispositionFilename(`attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.md; filename="resume_.md"`, 'extended')).toBe('résumé.md');
  });

  it('takes the plain name when there is no extended one, or when it does not decode', () => {
    expect(dispositionFilename('attachment; filename="report;final.md"', 'extended')).toBe('report;final.md');
    expect(dispositionFilename(`attachment; filename*=UTF-8''bad%ZZ.md; filename="plain.md"`, 'extended')).toBe('plain.md');
    expect(dispositionFilename(`attachment; filename*=UTF-8''bad%ZZ.md`, 'extended')).toBe('bad%ZZ.md');
    expect(dispositionFilename(`attachment; filename*=UTF-8''; filename*=UTF-8''bad%ZZ.md`, 'extended')).toBe('bad%ZZ.md');
  });

  it('names nothing when the header names nothing', () => {
    expect(dispositionFilename('inline', 'extended')).toBeNull();
    expect(dispositionFilename('inline; xfilename=wrong.md', 'extended')).toBeNull();
  });

  it('reads the first form by default, as an upload is read', () => {
    expect(dispositionFilename(`attachment; filename="resume_.md"; filename*=UTF-8''r%C3%A9sum%C3%A9.md`)).toBe('resume_.md');
  });
});
