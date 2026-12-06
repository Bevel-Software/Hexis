/**
 * Freeze `value` and everything it holds, and answer it.
 *
 * For a value that is kept and handed to more than one caller: a caller that
 * changed it would change it for the rest, and frozen, that fails where it is
 * tried. Plain data only (what JSON can hold).
 */
export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const inner of Object.values(value as Record<string, unknown>)) deepFreeze(inner);
  return value;
}
