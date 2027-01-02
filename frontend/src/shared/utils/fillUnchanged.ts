/**
 * `current` with what was found in every field that still holds what it held
 * `before`. A field somebody has changed in the meantime is theirs.
 */
export function fillUnchanged<T extends object>(current: T, before: T, found: Partial<T>): T {
  const next = { ...current };
  for (const name of Object.keys(found) as (keyof T)[]) {
    if (JSON.stringify(current[name]) === JSON.stringify(before[name])) next[name] = found[name] as T[keyof T];
  }
  return next;
}
