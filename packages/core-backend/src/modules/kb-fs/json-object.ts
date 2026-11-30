import { isAbsence } from '../../shared/fs.contract.js';

/**
 * A JSON object read through `readText`: null when nothing is there (an
 * absence), when the text does not parse, or when it parses to anything but
 * a plain object; any other read failure is thrown. One policy for every
 * reader that answers `IFsProbe.readJsonObject` (the disk, a branch read
 * from the repository).
 */
export async function readJsonObjectWith(
  readText: (p: string) => Promise<string>,
  p: string,
): Promise<Record<string, unknown> | null> {
  let text: string;
  try {
    text = await readText(p);
  } catch (err) {
    if (isAbsence(err)) return null;
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
}
