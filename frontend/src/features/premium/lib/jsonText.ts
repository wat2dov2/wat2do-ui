/**
 * JSON as a person reads it: a line for each field, with short lists kept on
 * one line. A raw line break never stands inside a JSON string, so only real
 * lists match.
 */
export function readableJson(value: unknown): string {
  return JSON.stringify(value, null, 2).replace(
    /\[\n\s+([^[\]{}]*?)\n\s+\]/g,
    (_, items: string) => `[${items.replace(/\n\s+/g, " ")}]`,
  );
}

/** One line of `readableJson`: how far it is indented, the field's name, and the rest. */
export function splitJsonLine(line: string): { indent: number; name: string; rest: string } {
  const [, spaces = "", name = "", rest = ""] = /^(\s*)("[^"]+": )?(.*)$/.exec(line) ?? [];
  return { indent: spaces.length, name, rest };
}
