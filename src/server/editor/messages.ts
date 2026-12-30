import { createHash } from "node:crypto";
import path from "node:path";
import { type Attachment, asImageType } from "../../core/domain.ts";
import { isDir, resolveReal } from "../../std/compat.ts";

export interface EditorMessage {
  role?: unknown;
  content?: unknown;
  tool_call_id?: unknown;
}

interface EditorContentPart {
  type?: unknown;
  text?: unknown;
  image_url?: { url?: string };
}

const COPILOT_NOISE_BLOCKS =
  /<(current_datetime|system_reminder|context|editorContext|attachments|tagged_files|reminderInstructions|environment_info|workspace_info)>.*?<\/\1>\s*/gs;
const USER_REQUEST_BLOCK = /<(userRequest|prompt)>(.*?)<\/\1>/s;
const WORKSPACE_IN_PROMPT = /(?:Current working directory: |the following folders:\s*\n- )([^\n]+)/;
const WINDOWS_PATH = /[A-Za-z]:[\\/][^\s`'"<>|*?]+/g;
const ENVIRONMENT_BLOCK = /<environment_info>(.*?)<\/environment_info>/s;
const CONTEXT_BLOCKS_TO_KEEP = /<(editorContext|attachments|tagged_files)>.*?<\/\1>/gs;
const IMAGE_DATA_URL = /^data:(image\/[\p{L}\p{N}_.+-]+);base64,(.+)/su;
const CHAT_HASH_LENGTH = 8;

const textsByMessage: WeakMap<EditorMessage, string> = new WeakMap();

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function joinedText(message: EditorMessage): string {
  const content: unknown = message.content;
  if (Array.isArray(content)) {
    return (content as EditorContentPart[])
      .filter((part: EditorContentPart): boolean => part.type === "text")
      .map((part: EditorContentPart): unknown => part.text ?? "")
      .join("");
  }
  return String(content ?? "");
}

export function messageText(message: EditorMessage): string {
  let text: string | undefined = textsByMessage.get(message);
  if (text === undefined) {
    text = joinedText(message);
    textsByMessage.set(message, text);
  }
  return text;
}

function userWords(copilotText: string): string {
  const block: RegExpExecArray | null = USER_REQUEST_BLOCK.exec(copilotText);
  return (block ? block[2] : copilotText).replace(COPILOT_NOISE_BLOCKS, "").trim();
}

export function lastUserText(messages: EditorMessage[]): string {
  const last: EditorMessage | undefined = messages.findLast(
    (message: EditorMessage): boolean => message.role === "user",
  );
  return last ? userWords(messageText(last)) : "";
}

function windowsPathParts(windowsPath: string): string[] {
  const root: string = path.win32.parse(windowsPath).root;
  const rest: string[] = windowsPath
    .slice(root.length)
    .split(/[\\/]+/)
    .filter((part: string): boolean => part !== "" && part !== ".");
  const parts: string[] = root ? [root.replaceAll("/", "\\"), ...rest] : rest;
  return parts.map((part: string): string => part.toLowerCase());
}

function namedWorkspace(messages: EditorMessage[]): string | null {
  for (const message of messages) {
    if (message.role !== "system" && message.role !== "user") continue;
    const found: RegExpExecArray | null = WORKSPACE_IN_PROMPT.exec(messageText(message));
    if (found) return found[1].trim();
  }
  return null;
}

function workspaceOfMentionedFile(messages: EditorMessage[], known: string[]): string | null {
  const said: string = messages
    .filter((message: EditorMessage): boolean => message.role === "user")
    .map(messageText)
    .join("\n");
  const deepestFirst: { repo: string; parts: string[] }[] = known
    .map((repo: string): { repo: string; parts: string[] } => ({
      repo,
      parts: windowsPathParts(repo),
    }))
    .sort((left, right): number => right.parts.length - left.parts.length);
  for (const mention of said.matchAll(WINDOWS_PATH)) {
    const parts: string[] = windowsPathParts(mention[0].replace(/[.,:;)]+$/, ""));
    const holder: { repo: string } | undefined = deepestFirst.find(
      (candidate): boolean =>
        parts.length >= candidate.parts.length &&
        candidate.parts.every((part: string, i: number): boolean => parts[i] === part),
    );
    if (holder) return holder.repo;
  }
  return null;
}

export interface EditorCwdOptions {
  readonly known?: string[];
  readonly remote?: boolean;
}

export function editorCwd(
  messages: EditorMessage[],
  { known = [], remote = false }: EditorCwdOptions = {},
): string | null {
  const workspace: string | null = namedWorkspace(messages);
  if (workspace === null) return workspaceOfMentionedFile(messages, known);
  if (remote) return workspace;
  return isDir(workspace) ? resolveReal(workspace) : null;
}

export function environment(messages: EditorMessage[]): string {
  for (const message of messages) {
    if (message.role !== "user") continue;
    const found: RegExpExecArray | null = ENVIRONMENT_BLOCK.exec(messageText(message));
    if (found) return found[1].split(/\s+/).filter(Boolean).join(" ");
  }
  return "";
}

export function chatId(messages: EditorMessage[], repo: string): string {
  const userTexts: string[] = messages
    .filter((message: EditorMessage): boolean => message.role === "user")
    .map(messageText);
  const requested: string | undefined = userTexts.find((text: string): boolean =>
    USER_REQUEST_BLOCK.test(text),
  );
  const opening: string = userWords(requested ?? userTexts[0] ?? "");
  const hash: string = createHash("sha1").update(`${repo}\n${opening}`).digest("hex");
  return `vscode:${hash.slice(0, CHAT_HASH_LENGTH)}`;
}

function lastUserMessage(messages: EditorMessage[]): EditorMessage {
  return messages.findLast((message: EditorMessage): boolean => message.role === "user") ?? {};
}

export function editorContext(messages: EditorMessage[]): string {
  return [...messageText(lastUserMessage(messages)).matchAll(CONTEXT_BLOCKS_TO_KEEP)]
    .map((found: RegExpExecArray): string => found[0])
    .join("\n");
}

export function images(messages: EditorMessage[]): Attachment[] {
  const content: unknown = lastUserMessage(messages).content;
  const parts: EditorContentPart[] = Array.isArray(content) ? content : [];
  return parts
    .filter((part: EditorContentPart): boolean => part.type === "image_url")
    .flatMap((part: EditorContentPart): Attachment[] => {
      const found: RegExpExecArray | null = IMAGE_DATA_URL.exec(part.image_url?.url ?? "");
      const mediaType = asImageType(found?.[1]);
      return found && mediaType ? [{ mediaType, data: found[2] }] : [];
    });
}
