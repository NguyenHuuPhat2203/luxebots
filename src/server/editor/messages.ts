/**
 * What is read of the messages an editor request carries: the user's words, the workspace it
 * names, the chat the conversation is, what it says about the machine, the editor's context
 * and the pasted images. Copilot resends the whole history in every request.
 */
import { createHash } from "node:crypto";
import path from "node:path";
import { type Attachment, asImageType } from "../../core/domain.ts";
import { isDir, resolveReal } from "../../std/compat.ts";

/** One message of an editor request, as far as what is read of it. */
export interface EditorMessage {
  role?: unknown;
  content?: unknown;
  tool_call_id?: unknown;
}

// Copilot wraps the user's words in housekeeping for its own model: the words sit in
// <userRequest> (Agent mode) or <prompt> (Ask mode) among <context>, <editorContext>,
// <attachments>, <reminderInstructions>, timestamps and "rename the chat" reminders. Only
// the words reach the router and the log; the editor blocks go to the developer apart.
const EDITOR_NOISE =
  /<(current_datetime|system_reminder|context|editorContext|attachments|tagged_files|reminderInstructions|environment_info|workspace_info)>.*?<\/\1>\s*/gs;
const USER_REQUEST = /<(userRequest|prompt)>(.*?)<\/\1>/s;

/** A content part of a message, as far as its text and an image. */
interface ContentPart {
  type?: unknown;
  text?: unknown;
  image_url?: { url?: string };
}

/** One message's text; content parts are joined (Python `str(None)` is "None"). */
export function text(m: EditorMessage): string {
  let c = m.content ?? (Object.hasOwn(m, "content") ? null : "");
  if (Array.isArray(c)) {
    c = (c as ContentPart[])
      .filter((p) => p.type === "text")
      .map((p) => p.text ?? "")
      .join("");
  }
  return c === null ? "None" : String(c);
}

/** The user's own words in one Copilot user message. */
function request(s: string): string {
  const hit = USER_REQUEST.exec(s);
  return (hit ? hit[2] : s).replace(EDITOR_NOISE, "").trim();
}

export function lastUserText(messages: EditorMessage[]): string {
  const m = messages.findLast((x) => x.role === "user");
  return m ? request(text(m)) : "";
}

// Ask mode: "Current working directory: X" in the system prompt's <environment_context>.
// Agent mode: "...workspace with the following folders:\n- X " in the first user message.
const EDITOR_CWD = /(?:Current working directory: |the following folders:\s*\n- )([^\n]+)/;
const ABS_PATH = /[A-Za-z]:[\\/][^\s`'"<>|*?]+/g; // a Windows path in the prompt

/** `PureWindowsPath(p).parts`, lower-cased for comparing (Windows paths are case-blind). */
function winParts(p: string): string[] {
  const root = path.win32.parse(p).root;
  const rest = p
    .slice(root.length)
    .split(/[\\/]+/)
    .filter((s) => s !== "" && s !== ".");
  return [...(root ? [root.replaceAll("/", "\\")] : []), ...rest].map((s) => s.toLowerCase());
}

/**
 * The workspace folder VS Code names in its prompt (first folder of a multi-root one):
 * resolved, and only when it is a directory here; `remote` (company server): as written,
 * a folder on the user's machine. When it names none (Ask mode sometimes), the known
 * workspace holding a file the prompt mentions (open file, attachment), deepest first.
 */
export function editorCwd(
  messages: EditorMessage[],
  known: string[] = [],
  remote = false,
): string | null {
  for (const m of messages) {
    const hit = ["system", "user"].includes(String(m.role)) ? EDITOR_CWD.exec(text(m)) : null;
    if (hit) {
      const ws = hit[1].trim();
      if (remote) return ws;
      return isDir(ws) ? resolveReal(ws) : null;
    }
  }
  const said = messages
    .filter((m) => m.role === "user")
    .map(text)
    .join("\n");
  // Windows paths whatever this machine runs: `ABS_PATH` finds no other kind.
  const repos = [...known].sort((a, b) => winParts(b).length - winParts(a).length);
  for (const hit of said.matchAll(ABS_PATH)) {
    const p = winParts(hit[0].replace(/[.,:;)]+$/, ""));
    for (const repo of repos) {
      const r = winParts(repo);
      if (p.length >= r.length && r.every((part, i) => p[i] === part)) return repo;
    }
  }
  return null;
}

const ENVIRONMENT = /<environment_info>(.*?)<\/environment_info>/s;

/** What Copilot says about the user's machine (OS, default shell), on one line. */
export function environment(messages: EditorMessage[]): string {
  for (const m of messages) {
    const hit = m.role === "user" ? ENVIRONMENT.exec(text(m)) : null;
    if (hit) return hit[1].split(/\s+/).filter(Boolean).join(" ");
  }
  return "";
}

/**
 * One chat per Copilot conversation. Copilot resends the whole history but no id, so
 * the conversation's first request (+ workspace) names it. ponytail: two conversations
 * opened with the same words in one workspace share a chat; Copilot summarizing a long
 * history changes the first request and starts a new one.
 */
export function chatId(messages: EditorMessage[], repo: string): string {
  const users = messages.filter((m) => m.role === "user").map(text);
  const asked = users.filter((t) => USER_REQUEST.test(t)); // Agent mode: skip context-only
  const first = (asked.length > 0 ? asked : users.length > 0 ? users : [""])[0];
  return `vscode:${createHash("sha1")
    .update(`${repo}\n${request(first)}`)
    .digest("hex")
    .slice(0, 8)}`;
}

// What Copilot tells its own model about the editor that is worth passing on: the open file
// and selection, attached files and symbols (#file, #sym). Its tool reminders are not.
const EDITOR_KEEP = /<(editorContext|attachments|tagged_files)>.*?<\/\1>/gs;
const DATA_URL = /^data:(image\/[\p{L}\p{N}_.+-]+);base64,(.+)/su;

function lastUser(messages: EditorMessage[]): EditorMessage {
  return messages.findLast((m) => m.role === "user") ?? {};
}

export function editorContext(messages: EditorMessage[]): string {
  return [...text(lastUser(messages)).matchAll(EDITOR_KEEP)].map((h) => h[0]).join("\n");
}

/** Pasted images (`image_url` data URLs) of the last user message; remote URLs skipped. */
export function images(messages: EditorMessage[]): Attachment[] {
  const c = lastUser(messages).content;
  const parts: ContentPart[] = Array.isArray(c) ? c : [];
  return parts
    .filter((p) => p.type === "image_url")
    .map((p) => p.image_url?.url ?? "")
    .flatMap((u) => {
      const h = DATA_URL.exec(u);
      const mediaType = asImageType(h?.[1]);
      return h && mediaType ? [{ mediaType, data: h[2] }] : [];
    });
}
