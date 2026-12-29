// The composer's pure parts: no React, no DOM, so node's tests use them too.

export const PDF = "application/pdf";
/** What can be attached to a message. */
export const ATTACH_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", PDF] as const;
const MAX_ATTACHED = 4;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_PDF_BYTES = 20 * 1024 * 1024;
export const ATTACH_LIMITS =
  "Up to 4 files: images (png, jpeg, gif, webp) of 5 MB, PDFs of 20 MB and about 100 pages.";

/** An image or a PDF the person attached: `data` is base64 without the `data:` prefix. */
export type Pic = { media_type: string; data: string; name: string };
/** What the composer hands over to be sent. */
export type Draft = { text: string; images: Pic[] };

/** The files of a drop, a paste or a picker that are images or PDFs. */
export const attachable = <F extends { type: string }>(list: ArrayLike<F> | null): F[] =>
  Array.from(list ?? []).filter((f) => f.type.startsWith("image/") || f.type === PDF);

/** Why a file cannot join the `have` files already attached, or null when it can (the server checks again). */
export function checkFile(
  f: { name: string; type: string; size: number },
  have: number,
): string | null {
  if (have >= MAX_ATTACHED) return `Only ${MAX_ATTACHED} files fit in one message.`;
  if (!(ATTACH_TYPES as readonly string[]).includes(f.type))
    return `${f.name} is not a png, jpeg, gif or webp image, nor a PDF.`;
  const [most, said] = f.type === PDF ? [MAX_PDF_BYTES, "20 MB"] : [MAX_IMAGE_BYTES, "5 MB"];
  if (f.size > most) return `${f.name} is larger than ${said}.`;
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

/** The key events the composer decides on (a `KeyboardEvent` has these). */
export type KeyEvent = {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
};

/** What a press of a key means once the menus (`@` files, the palette) have declined it. `send`: Enter (the page steers
 *  while the agent works, else it starts a turn); `followUp`: Ctrl+Enter, Ctrl+Q (kept for after the turn; sends at once
 *  when none runs); `dequeue`: the last queued message back into the composer; `approve`, `deny`: the call that waits;
 *  `stop`: the turn; `history`: Up or Down through the lines sent; `ignore`: swallow the key and do nothing. */
export type KeyAct =
  | "send"
  | "followUp"
  | "dequeue"
  | "approve"
  | "deny"
  | "stop"
  | "history"
  | "ignore";

/** The half second after a tool slip appears in which Enter and the approve key do nothing, so a key pressed for
 *  something else does not answer it. */
export const ARM_MS = 500;

export type KeyState = {
  turnRuns: boolean; // the chat's turn runs
  empty: boolean; // nothing typed, no image
  queued: boolean; // there is a queued message to take back
  walking: boolean; // Up and Down may walk the lines sent: the text is empty or already one of them
  slipFor: number | null; // ms since a tool call began to wait in this chat; null when none waits
};

/** What `k` does in the composer, or null when it is plain typing. */
export function composerKey(k: KeyEvent, s: KeyState): KeyAct | null {
  if (k.key === "Escape") return s.slipFor !== null ? "deny" : s.turnRuns ? "stop" : null;
  if (k.key === "Enter" && !k.shiftKey) {
    if (s.slipFor !== null && s.slipFor < ARM_MS) return "ignore";
    if (k.ctrlKey || k.metaKey) return s.slipFor !== null && s.empty ? "approve" : "followUp";
    return "send";
  }
  if ((k.key === "q" || k.key === "Q") && k.ctrlKey && !k.metaKey && !k.altKey && !k.shiftKey)
    return "followUp";
  if (k.key === "ArrowUp" || k.key === "ArrowDown") {
    if (k.altKey || k.shiftKey) return k.key === "ArrowUp" && s.queued ? "dequeue" : null;
    return s.walking ? "history" : null;
  }
  return null;
}

/** Whether Enter on `text` (with `images` attached) while a tool call waits denies it and sends the message: a `/` line is
 *  a command that goes straight to the harness and denies nothing; images alone are a message. */
export const deniesOnSend = (text: string, images = 0) =>
  text.trim() === "" ? images > 0 : !text.trim().startsWith("/");

/** Whether there is something to send: words or an image. */
export const canSend = (text: string, images: number) => text.trim() !== "" || images > 0;

/** Whether the round button is Stop: the turn runs and the input holds nothing (no text, no image). */
export const isStop = (turnRuns: boolean, text: string, images: number) =>
  turnRuns && text === "" && images === 0;

/** Whether the human is writing: any text (even blank) or an image is in the input. */
export const isTyping = (text: string, images: number) => text !== "" || images > 0;

/** Two drafts as one: what came back, then what is typed (a blank line between, none when either is empty). */
export const joinDraft = (restored: string, typed: string) =>
  restored && typed ? `${restored}\n\n${typed}` : restored || typed;

/** Every key of the chat: what the composer reads, then the page's own (Ctrl+O in `Frame.tsx`, Ctrl+B in `useSide.ts`, Ctrl+\, Ctrl+N, Ctrl+P and Ctrl+W in `App.tsx`).
 *  `keys` are alternatives; each is a chord of keys pressed together. */
export const KEYS: readonly { keys: readonly (readonly string[])[]; does: string }[] = [
  {
    keys: [["Enter"]],
    does: "Send; while the agent works, steer: the message goes into the running turn",
  },
  { keys: [["Shift", "Enter"]], does: "New line" },
  {
    keys: [
      ["Ctrl", "Enter"],
      ["Cmd", "Enter"],
      ["Ctrl", "Q"],
    ],
    does: "While the agent works, queue a follow-up: it is sent when the turn ends",
  },
  {
    keys: [
      ["Alt", "Up"],
      ["Shift", "Up"],
    ],
    does: "Take the last queued message back into the input",
  },
  { keys: [["Up"], ["Down"]], does: "Earlier and later lines you sent (empty input)" },
  {
    keys: [["Esc"]],
    does: "Close the open menu; with none open, stop the turn and take every queued message back",
  },
  {
    keys: [
      ["Ctrl", "Enter"],
      ["Cmd", "Enter"],
    ],
    does: "A tool call waits and the input is empty: approve it",
  },
  { keys: [["Esc"]], does: "A tool call waits: deny it" },
  {
    keys: [["Enter"]],
    does: "A tool call waits and there is text or an image: deny it and send the message",
  },
  {
    keys: [["Enter"]],
    does: "First half second after a tool call appears: Enter and Ctrl/Cmd+Enter (also with text) do nothing; Esc works",
  },
  { keys: [["/"]], does: "Commands" },
  { keys: [["@"]], does: "Insert a file path" },
  { keys: [["Ctrl", "V"]], does: "Paste an image" },
  { keys: [["Ctrl", "O"]], does: "Open every tool block, or fold them again" },
  {
    keys: [["Ctrl", "\\"]],
    does: "Show or hide what is beside the chat: team, changes, files, git, canvas, office",
  },
  { keys: [["Ctrl", "P"]], does: "Find a file and open it beside the chat" },
  { keys: [["Ctrl", "W"]], does: "Close the open file or web page (in the desktop app)" },
  { keys: [["Ctrl", "B"]], does: "Show or hide the task list" },
  { keys: [["Ctrl", "N"]], does: "New task (in the desktop app)" },
  { keys: [["?"]], does: "This list" },
];
