/**
 * The synthetic PDF the file readers' own suites read: one page of text,
 * intact or with a damaged cross-reference table. A suite of another module
 * that serves or stores such a file takes it from HERE, as it takes the
 * readers from `real-readers.ts`, rather than from the workspace module's own
 * fixtures folder.
 */
export { xrefPdf } from '../modules/workspace/file-readers/__tests__/fixtures/damaged-pdf.js';
