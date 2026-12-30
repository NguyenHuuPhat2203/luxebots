// What the page knows of the messages it steered into a running turn: pure, no React and no DOM, so node checks it
// (tests/ui/steer_marks.test.ts). A steer is sent with a client id; the stream's `delivered {client}` says the developer read
// it, and Esc may give it back. The transcript's line for it (`human`, `told`) says only that it was sent while the
// developer worked.

/** `read`: the developer read the message. `back`: it came back to the composer (Esc, Alt+Up) before that. */
export type Marks = Readonly<Record<string, "read" | "back">>;
export const NO_MARKS: Marks = {};

/** `id` was read. A message that came back stays back: its text is in the composer now. */
export const markRead = (m: Marks, id: string): Marks => (m[id] ? m : { ...m, [id]: "read" });

/** The messages `ids` came back to the composer. */
export const markBack = (m: Marks, ids: readonly string[]): Marks =>
  ids.length ? { ...m, ...Object.fromEntries(ids.map((id) => [id, "back"])) } : m;

/** The client id of a human line the server did not tell to the developer (`told` false, its `client` kept): that text
 *  became a turn of its own, so no `delivered` will come for it and its card must not wait for one. Null for any other
 *  message. */
export const unsteered = (m: { type: string; client?: string; told?: boolean }) =>
  m.type === "human" && m.client && !m.told ? m.client : null;

/** The note under a human's line that was sent while the developer worked (`told`), or null when it has none. Read is
 *  known only from `delivered` (the log keeps none), so `told` alone never says "steered": until the signal comes the
 *  line is "waiting for the developer" only if this page sent it and still waits for it (`waiting`: the ids of its steer
 *  cards); after a reload `marks` is empty and the card is gone, so every other line is the plain fact. */
export function steerNote(
  m: { told?: boolean; client?: string },
  marks: Marks,
  waiting: ReadonlySet<string>,
): string | null {
  if (!m.told) return null;
  const mark = m.client === undefined ? undefined : marks[m.client];
  if (mark === "read") return "steered into the running turn";
  if (mark === "back") return "taken back before the developer read it";
  return m.client !== undefined && waiting.has(m.client)
    ? "waiting for the developer"
    : "sent while the developer worked";
}
