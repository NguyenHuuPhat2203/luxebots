// The composer's pure parts: no React, no DOM, so node's tests use them too.

export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export const MAX_IMAGES = 4;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const IMAGE_LIMITS = "Up to 4 images, 5 MB each: png, jpeg, gif or webp.";

/** Why a file cannot join the `have` images already attached, or null when it can (the server checks again). */
export function checkImage(
  f: { name: string; type: string; size: number },
  have: number,
): string | null {
  if (have >= MAX_IMAGES) return `Only ${MAX_IMAGES} images fit in one message.`;
  if (!(IMAGE_TYPES as readonly string[]).includes(f.type))
    return `${f.name} is not a png, jpeg, gif or webp image.`;
  if (f.size > MAX_IMAGE_BYTES) return `${f.name} is larger than 5 MB.`;
  return null;
}

/** Up (-1) or Down (+1) through `history` (oldest first). `at` is where the walk stands: an index, or `history.length`
 *  for "not browsing" (the empty input). Returns the new place and the text it shows, or null when there is nowhere to go. */
export function stepHistory(
  history: readonly string[],
  at: number,
  dir: -1 | 1,
): { at: number; text: string } | null {
  const next = at + dir;
  if (next < 0 || next > history.length || history.length === 0) return null;
  return { at: next, text: history[next] ?? "" };
}

/** The `@word` the caret is in: an `@` at the start or after a space, then non-space characters up to the caret. */
export type AtWord = { start: number; end: number; query: string };
export function atWord(text: string, caret: number): AtWord | null {
  const m = /(?:^|\s)@(\S*)$/.exec(text.slice(0, caret));
  if (!m) return null;
  const start = caret - m[1].length - 1;
  let end = caret;
  while (end < text.length && !/\s/.test(text[end])) end++;
  return { start, end, query: m[1] };
}

/** `text` with the `@word` replaced by `path` and a space; `caret` is where the caret goes. */
export function replaceAt(text: string, w: AtWord, path: string): { text: string; caret: number } {
  const head = `${text.slice(0, w.start)}${path} `;
  return { text: head + text.slice(w.end), caret: head.length };
}

/** Whether the `@` list stays closed after Esc: only while the caret is still in the `@word` that was closed (`start`);
 *  once it moves to another `@` or leaves it, the list may open again. */
export const keepClosed = (closed: number | null, start: number | null) =>
  closed !== null && closed === start ? closed : null;
