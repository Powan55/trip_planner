/** Control, line-break and direction characters. The zero-width joiner stays: emoji and some scripts need it. */
export const UNSAFE_CHARS = /[\p{Cc}\p{Zl}\p{Zp}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

/** The first `max` characters as a reader counts them, so an emoji is never cut in two. */
export function firstChars(text: string, max: number): string {
  if (text.length <= max) return text;
  const chars = Intl.Segmenter
    ? Array.from(new Intl.Segmenter().segment(text), (s) => s.segment)
    : Array.from(text);
  const kept = chars.slice(0, max);
  // One character can hold any number of code units, and a synced field has a size limit.
  while (kept.join('').length > max * 3) kept.pop();
  return kept.join('');
}
