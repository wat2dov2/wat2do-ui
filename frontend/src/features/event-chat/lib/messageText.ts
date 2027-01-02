/** An address in a message: with its scheme, with www, or a bare one under an ending people send. */
const LINK =
  /(?:https?:\/\/|\bwww\.)[^\s<>"]+|\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|ca|net|org|io|co|me|gg|ly|xyz|info|app|dev|link|site|shop|edu|tv|ai|store|club|page)\b(?:\/[^\s<>"]*)?/gi;
/** What ends the sentence and not the address before it. */
const AFTER_LINK = /[.,!?;:'"\u00bb\u3002\uff01\uff1f)\]}]+$/;

const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|[#*0-9]\ufe0f?\u20e3|\u200d|\ufe0f|[\u{e0020}-\u{e007f}]|\s)+$/u;
/** As many as look like a picture and not like a line of text. */
const LARGE_EMOJI = 3;

export type TextPart = { text: string; href: string | null };

/** A message cut at its links. An address loses a bracket after it only when none was opened inside it. */
export function textParts(body: string): TextPart[] {
  const parts: TextPart[] = [];
  let from = 0;
  for (const match of body.matchAll(LINK)) {
    // "sam@example.com" is no page to open.
    if (body[match.index - 1] === "@") continue;
    let text = match[0];
    const after = AFTER_LINK.exec(text)?.[0] ?? "";
    text = text.slice(0, text.length - after.length);
    if (after.startsWith(")") && text.includes("(")) text += ")";
    const address = /^https?:\/\//i.test(text) ? text : `https://${text}`;
    if (!URL.canParse(address)) continue;
    if (match.index > from) parts.push({ text: body.slice(from, match.index), href: null });
    parts.push({ text, href: address });
    from = match.index + text.length;
  }
  if (from < body.length) parts.push({ text: body.slice(from), href: null });
  return parts;
}

/** Up to three emoji and nothing else, which are drawn large. */
export function isLargeEmoji(body: string): boolean {
  if (body.length > 60 || !EMOJI_ONLY.test(body) || /^[\d\s#*]+$/.test(body)) return false;
  return [...new Intl.Segmenter().segment(body.replace(/\s/g, ""))].length <= LARGE_EMOJI;
}
