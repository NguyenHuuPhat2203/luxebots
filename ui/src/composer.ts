export const PDF: "application/pdf" = "application/pdf";
export const ATTACH_TYPES: readonly ["image/png", "image/jpeg", "image/gif", "image/webp", string] =
  ["image/png", "image/jpeg", "image/gif", "image/webp", PDF] as const;
const MAX_ATTACHED: number = 4;
export const MAX_IMAGE_BYTES: number = 5 * 1024 * 1024;
export const MAX_PDF_BYTES: number = 20 * 1024 * 1024;
export const ATTACH_LIMITS: string =
  "Up to 4 files: images (png, jpeg, gif, webp) of 5 MB, PDFs of 20 MB and about 100 pages.";

export type Pic = { mediaType: string; data: string; name: string };
export type Draft = { text: string; images: Pic[] };

export const attachable = <F extends { type: string }>(list: ArrayLike<F> | null): F[] =>
  Array.from(list ?? []).filter(
    (file: F): boolean => file.type.startsWith("image/") || file.type === PDF,
  );

type SizeLimit = { bytes: number; label: string };

const sizeLimit = (type: string): SizeLimit =>
  type === PDF
    ? { bytes: MAX_PDF_BYTES, label: "20 MB" }
    : { bytes: MAX_IMAGE_BYTES, label: "5 MB" };

export function checkFile(
  file: { name: string; type: string; size: number },
  have: number,
): string | null {
  if (have >= MAX_ATTACHED) return `Only ${MAX_ATTACHED} files fit in one message.`;
  if (!(ATTACH_TYPES as readonly string[]).includes(file.type))
    return `${file.name} is not a png, jpeg, gif or webp image, nor a PDF.`;
  const limit: SizeLimit = sizeLimit(file.type);
  return file.size > limit.bytes ? `${file.name} is larger than ${limit.label}.` : null;
}

export function stepHistory(
  history: readonly string[],
  position: number,
  direction: -1 | 1,
): { position: number; text: string } | null {
  const next: number = position + direction;
  if (next < 0 || next > history.length || history.length === 0) return null;
  return { position: next, text: history[next] ?? "" };
}

export type AtWord = { start: number; end: number; query: string };
export function atWord(text: string, caret: number): AtWord | null {
  const match: RegExpExecArray | null = /(?:^|\s)@(\S*)$/.exec(text.slice(0, caret));
  if (!match) return null;
  const start: number = caret - match[1].length - 1;
  let end: number = caret;
  while (end < text.length && !/\s/.test(text[end])) end++;
  return { start, end, query: match[1] };
}

export function replaceAt(
  text: string,
  word: AtWord,
  path: string,
): { text: string; caret: number } {
  const head: string = `${text.slice(0, word.start)}${path} `;
  return { text: head + text.slice(word.end), caret: head.length };
}

export const keepClosed = (closed: number | null, start: number | null): number | null =>
  closed !== null && closed === start ? closed : null;

export type KeyEvent = {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
};

export type KeyAct =
  | "send"
  | "followUp"
  | "dequeue"
  | "approve"
  | "deny"
  | "stop"
  | "history"
  | "ignore";

export const ARM_MS: number = 500;

export type KeyState = {
  turnRuns: boolean;
  empty: boolean;
  queued: boolean;
  walking: boolean;
  slipFor: number | null;
};

function escapeAct(state: KeyState): KeyAct | null {
  if (state.slipFor !== null) return "deny";
  return state.turnRuns ? "stop" : null;
}

function enterAct(event: KeyEvent, state: KeyState): KeyAct {
  if (state.slipFor !== null && state.slipFor < ARM_MS) return "ignore";
  if (!(event.ctrlKey || event.metaKey)) return "send";
  return state.slipFor !== null && state.empty ? "approve" : "followUp";
}

function arrowAct(event: KeyEvent, state: KeyState): KeyAct | null {
  if (event.altKey || event.shiftKey)
    return event.key === "ArrowUp" && state.queued ? "dequeue" : null;
  return state.walking ? "history" : null;
}

const isQueueKey = (event: KeyEvent): boolean =>
  (event.key === "q" || event.key === "Q") &&
  event.ctrlKey &&
  !(event.metaKey || event.altKey || event.shiftKey);

export function composerKey(event: KeyEvent, state: KeyState): KeyAct | null {
  if (event.key === "Escape") return escapeAct(state);
  if (event.key === "Enter" && !event.shiftKey) return enterAct(event, state);
  if (isQueueKey(event)) return "followUp";
  if (event.key === "ArrowUp" || event.key === "ArrowDown") return arrowAct(event, state);
  return null;
}

export const deniesOnSend = (text: string, images = 0): boolean =>
  text.trim() === "" ? images > 0 : !text.trim().startsWith("/");

export const canSend = (text: string, images: number): boolean => text.trim() !== "" || images > 0;

export const isStop = (turnRuns: boolean, text: string, images: number): boolean =>
  turnRuns && text === "" && images === 0;

export const isTyping = (text: string, images: number): boolean => text !== "" || images > 0;

export const joinDraft = (restored: string, typed: string): string =>
  restored && typed ? `${restored}\n\n${typed}` : restored || typed;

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
