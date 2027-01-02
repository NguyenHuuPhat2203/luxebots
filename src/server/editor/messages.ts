import { createHash } from "node:crypto";
import path from "node:path";
import { type Attachment, asImageType } from "../../core/domain.ts";
import { isDir, resolveReal } from "../../std/files.ts";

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

const COPILOT_NOISE_TAGS = [
  "current_datetime",
  "system_reminder",
  "context",
  "editorContext",
  "attachments",
  "tagged_files",
  "reminderInstructions",
  "environment_info",
  "workspace_info",
];
const USER_REQUEST_TAGS = ["userRequest", "prompt"];
const TRAILING_SPACE = /\s*/y;
const PUNCTUATION_AFTER_A_PATH = ".,:;)";
const WORKSPACE_IN_PROMPT = /(?:Current working directory: |the following folders:\s*\n- )([^\n]+)/;
const WINDOWS_PATH = /[A-Za-z]:[\\/][^\s`'"<>|*?]+/g;
const ENVIRONMENT_TAGS = ["environment_info"];
const CONTEXT_TAGS_TO_KEEP = ["editorContext", "attachments", "tagged_files"];
const IMAGE_DATA_URL = /^data:(image\/[\p{L}\p{N}_.+-]+);base64,(.+)/su;
const CHAT_HASH_LENGTH = 8;

const textsByMessage: WeakMap<EditorMessage, string> = new WeakMap();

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

interface TaggedBlock {
  readonly start: number;
  readonly end: number;
  readonly inner: string;
}

function* taggedBlocks(text: string, tags: readonly string[]): Generator<TaggedBlock> {
  const openings = new RegExp(`<(${tags.join("|")})>`, "g");
  const unclosed = new Set<string>();
  for (let found = openings.exec(text); found !== null; found = openings.exec(text)) {
    const [opening, tag] = found;
    if (unclosed.has(tag)) continue;
    const closing: string = `</${tag}>`;
    const innerEnd: number = text.indexOf(closing, openings.lastIndex);
    if (innerEnd < 0) {
      unclosed.add(tag);
      continue;
    }
    const end: number = innerEnd + closing.length;
    yield { start: found.index, end, inner: text.slice(found.index + opening.length, innerEnd) };
    openings.lastIndex = end;
  }
}

function firstBlock(text: string, tags: readonly string[]): TaggedBlock | undefined {
  return taggedBlocks(text, tags).next().value ?? undefined;
}

function withoutNoise(text: string): string {
  let kept: string = "";
  let from: number = 0;
  for (const { start, end } of taggedBlocks(text, COPILOT_NOISE_TAGS)) {
    kept += text.slice(from, start);
    TRAILING_SPACE.lastIndex = end;
    TRAILING_SPACE.exec(text);
    from = TRAILING_SPACE.lastIndex;
  }
  return kept + text.slice(from);
}

function userWords(copilotText: string): string {
  const block: TaggedBlock | undefined = firstBlock(copilotText, USER_REQUEST_TAGS);
  return withoutNoise(block?.inner ?? copilotText).trim();
}

function withoutTrailingPunctuation(mention: string): string {
  let end: number = mention.length;
  while (end > 0 && PUNCTUATION_AFTER_A_PATH.includes(mention[end - 1])) end -= 1;
  return mention.slice(0, end);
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
    const parts: string[] = windowsPathParts(withoutTrailingPunctuation(mention[0]));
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
    const found: TaggedBlock | undefined = firstBlock(messageText(message), ENVIRONMENT_TAGS);
    if (found) return found.inner.split(/\s+/).filter(Boolean).join(" ");
  }
  return "";
}

export function chatId(messages: EditorMessage[], repo: string): string {
  const userTexts: string[] = messages
    .filter((message: EditorMessage): boolean => message.role === "user")
    .map(messageText);
  const requested: string | undefined = userTexts.find(
    (text: string): boolean => firstBlock(text, USER_REQUEST_TAGS) !== undefined,
  );
  const opening: string = userWords(requested ?? userTexts[0] ?? "");
  const hash: string = createHash("sha1").update(`${repo}\n${opening}`).digest("hex");
  return `vscode:${hash.slice(0, CHAT_HASH_LENGTH)}`;
}

function lastUserMessage(messages: EditorMessage[]): EditorMessage {
  return messages.findLast((message: EditorMessage): boolean => message.role === "user") ?? {};
}

export function editorContext(messages: EditorMessage[]): string {
  const text: string = messageText(lastUserMessage(messages));
  return [...taggedBlocks(text, CONTEXT_TAGS_TO_KEEP)]
    .map(({ start, end }: TaggedBlock): string => text.slice(start, end))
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
