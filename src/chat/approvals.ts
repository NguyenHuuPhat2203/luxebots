import { randomBytes } from "node:crypto";
import {
  type Approval,
  describeForHumans,
  needsApproval,
  type RequestAccess,
  type Tier,
  type ToolQuestion,
  tierOf,
  type WebWatch,
} from "../core/domain.ts";
import type { SlipMessage, SlipOutcome, ToolData } from "../core/wire.ts";
import { readJson, writeJson } from "../std/files.ts";

export interface ToolSlipSink {
  slip(chat: string, kind: "tool", key: string, text: string, data: ToolData): void;
  slipClosed(chat: string, kind: "tool", key: string, outcome: SlipOutcome): void;
}

export type SlotLender = <Result>(wait: () => Promise<Result>) => Promise<Result>;

export interface Verdict {
  approved: boolean;
  reason?: string;
  scope?: "once" | "chat";
}

export interface Asker {
  readonly chat: string;
  readonly held?: boolean;
  readonly careful?: boolean;
}

type ShownData = ToolData & { once?: boolean };

interface PendingCall {
  readonly chat: string;
  readonly tool: string;
  readonly isOnce: boolean;
  readonly ask: SlipMessage;
  readonly settle: (verdict: string | null, options?: { withdrawn: boolean }) => void;
}

interface ToolCall {
  readonly chat: string;
  readonly held?: boolean;
  readonly careful?: boolean;
  readonly tool: string;
  readonly input: Record<string, unknown>;
  readonly signal: AbortSignal;
  readonly tier: Tier;
}

export interface WebWatchRules {
  readonly typed: () => string;
  readonly told: () => void;
}

type Asked = Exclude<ReturnType<ToolQuestion>, { refused: string }>;

const TOOL_KEY_PREFIX: string = "tool:";
const TOOL_KEY_BYTES: number = 4;
const MAX_SHOWN_CHARS: number = 20_000;
const SHOWN_AS_ONE_FIELD: Readonly<Record<string, string>> = {
  Bash: "command",
  PowerShell: "command",
  Monitor: "command",
  checks: "command",
  Write: "file_path",
  Edit: "file_path",
  MultiEdit: "file_path",
  NotebookEdit: "notebook_path",
  WebFetch: "url",
};
const STOPPED: string = "the run was stopped";
const MAX_SEEN_ADDRESSES: number = 2000;

export const isToolKey = (key: string): boolean => key.startsWith(TOOL_KEY_PREFIX);

const madeVisible = (text: string): string =>
  text.replace(
    /\p{Cf}/gu,
    (hidden) => `⟨U+${(hidden.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`,
  );

const isGuardedWrite = (tool: string, tier: Tier): boolean =>
  tier === "exec" && tierOf(tool) === "write";

function detailOf({ tool, input, tier }: ToolCall): string {
  const field = isGuardedWrite(tool, tier) ? undefined : SHOWN_AS_ONE_FIELD[tool];
  const found = field === undefined ? undefined : input[field];
  return madeVisible(typeof found === "string" ? found : describeForHumans(input));
}

const tooLongToShow = (length: number): string =>
  `this call is ${length} characters long, more than the ${MAX_SHOWN_CHARS} the human can be shown` +
  " to approve it: make it shorter, or put the text into a file and name the file";

function addressKey(url: string): string | null {
  const parsed = URL.parse(url);
  return parsed === null
    ? null
    : `${parsed.host}${parsed.pathname.replace(/\/+$/, "")}${parsed.search}`;
}

function addressKeysIn(text: string): string[] {
  const found = text.match(/https?:\/\/[^\s<>"'`)\]}\\]+/g) ?? [];
  return found.flatMap((url) => addressKey(url.replace(/[.,;:!?]+$/, "")) ?? []);
}

const chatsIn = (stored: unknown): string[] =>
  Array.isArray(stored) ? stored.filter((chat) => typeof chat === "string") : [];

const pastFileOf = (file: string): string => `${file}.past`;

export class Approvals {
  private readonly host: ToolSlipSink;
  private readonly waiting = new Map<string, PendingCall>();
  private readonly granted = new Map<string, Set<string>>();
  private readonly chatsThatReadWeb: Set<string>;
  private readonly pastWebChats: Set<string>;
  private readonly file: string | null;
  private readonly lendSlotWhile: SlotLender;
  private readonly addressesSeen = new Map<string, Set<string>>();

  constructor(
    host: ToolSlipSink,
    file: string | null = null,
    lendSlotWhile: SlotLender = <Result>(wait: () => Promise<Result>): Promise<Result> => wait(),
  ) {
    this.host = host;
    this.file = file;
    this.lendSlotWhile = lendSlotWhile;
    this.chatsThatReadWeb = new Set(file === null ? [] : chatsIn(readJson(file, [])));
    this.pastWebChats = new Set(file === null ? [] : chatsIn(readJson(pastFileOf(file), [])));
  }

  private save(): void {
    if (this.file === null) return;
    writeJson(pastFileOf(this.file), [...this.pastWebChats]);
    writeJson(this.file, [...this.chatsThatReadWeb]);
  }

  gate(
    asker: string | Asker,
    mode: Approval,
    questions: ReadonlyMap<string, ToolQuestion> = new Map(),
  ): NonNullable<RequestAccess["canUseTool"]> {
    const who: Asker = typeof asker === "string" ? { chat: asker } : asker;
    return (
      tool: string,
      input: Record<string, unknown>,
      signal: AbortSignal,
      tier?: Tier,
    ): Promise<string | null> => {
      const call = { ...who, tool, input, signal, tier: tier ?? tierOf(tool) };
      const question = questions.get(tool);
      return question === undefined ? this.askUnder(mode, call) : this.askOnce(call, question);
    };
  }

  private askOnce(call: ToolCall, question: ToolQuestion): Promise<string | null> {
    const asked = question(call.input);
    return "refused" in asked ? Promise.resolve(asked.refused) : this.askHuman(call, asked);
  }

  private askUnder(mode: Approval, call: ToolCall): Promise<string | null> {
    const { chat, tool, tier } = call;
    const mustAsk =
      (tier === "keep" && call.careful === true) ||
      ((tier === "exec" || tier === "keep") && this.chatsThatReadWeb.has(chat));
    return needsApproval(mode, tool, tier) || mustAsk ? this.askHuman(call) : Promise.resolve(null);
  }

  private askHuman(call: ToolCall, asked?: Asked): Promise<string | null> {
    const { chat, tool, signal, tier } = call;
    const onlyOnce = call.held === true || isGuardedWrite(tool, tier);
    if (asked === undefined && !onlyOnce && this.granted.get(chat)?.has(tool)) {
      return Promise.resolve(null);
    }
    const detail = asked === undefined ? detailOf(call) : madeVisible(asked.text);
    if (detail.length > MAX_SHOWN_CHARS) return Promise.resolve(tooLongToShow(detail.length));
    const key = `${TOOL_KEY_PREFIX}${randomBytes(TOOL_KEY_BYTES).toString("hex")}`;
    const data: ShownData = {
      tool,
      tier: tier === "exec" ? "exec" : "write",
      detail,
      ...(onlyOnce && { once: true }),
      ...(asked !== undefined && {
        definition: JSON.parse(madeVisible(JSON.stringify(asked.definition))),
      }),
    };
    const text = asked === undefined ? `Allow ${tool}?\n${detail}` : detail;
    const isFirstOfChat = ![...this.waiting.values()].some((pending) => pending.chat === chat);
    const answered = this.register({ chat, key, tool, text, data, signal });
    this.host.slip(chat, "tool", key, text, data);
    if (signal.aborted) this.waiting.get(key)?.settle(STOPPED, { withdrawn: true });
    return isFirstOfChat ? this.lendSlotWhile(() => answered) : answered;
  }

  private register(slip: {
    chat: string;
    key: string;
    tool: string;
    text: string;
    data: ShownData;
    signal: AbortSignal;
  }): Promise<string | null> {
    const { chat, key, tool, text, data, signal } = slip;
    const done = Promise.withResolvers<string | null>();
    const settle = (verdict: string | null, options = { withdrawn: false }): void => {
      if (!this.waiting.delete(key)) return;
      signal.removeEventListener("abort", stopped);
      const answered: SlipOutcome = verdict === null ? "approved" : "rejected";
      this.host.slipClosed(chat, "tool", key, options.withdrawn ? "withdrawn" : answered);
      done.resolve(verdict);
    };
    const stopped = (): void => settle(STOPPED, { withdrawn: true });
    const ask: SlipMessage = {
      type: "ask",
      kind: "tool",
      key,
      channel: chat,
      gate: null,
      text,
      taskId: null,
      data,
    };
    const isOnce = data.definition !== undefined || data.once === true;
    this.waiting.set(key, { chat, tool, isOnce, ask, settle });
    signal.addEventListener("abort", stopped, { once: true });
    return done.promise;
  }

  answer(chat: string, key: string, verdict: Verdict): string | null {
    const pending = this.waiting.get(key);
    if (pending === undefined || pending.chat !== chat) return null;
    if (!verdict.approved) {
      pending.settle(verdict.reason?.trim() || "the human denied it");
      return `denied ${pending.tool}`;
    }
    pending.settle(null);
    if (verdict.scope !== "chat" || pending.isOnce) return `approved ${pending.tool}`;
    const tools = this.granted.get(chat) ?? new Set<string>();
    this.granted.set(chat, tools.add(pending.tool));
    for (const other of this.pendingOf(chat)) {
      if (other.tool === pending.tool && !other.isOnce) other.settle(null);
    }
    return `approved ${pending.tool} for this chat`;
  }

  denyForText(chat: string, text: string): void {
    this.denyAll(
      chat,
      text.trim() === ""
        ? "the human sent an image instead"
        : `the human sent a message instead: ${text}`,
    );
  }

  denyAll(chat: string, why: string): number {
    const pending = this.pendingOf(chat);
    for (const call of pending) call.settle(why);
    return pending.length;
  }

  private pendingOf(chat: string): PendingCall[] {
    return [...this.waiting.values()].filter((pending) => pending.chat === chat);
  }

  forget(chat: string): void {
    this.granted.delete(chat);
    this.addressesSeen.delete(chat);
    if (!this.chatsThatReadWeb.delete(chat)) return;
    this.pastWebChats.add(chat);
    this.save();
  }

  erased(chat: string): void {
    if (this.pastWebChats.delete(chat)) this.save();
  }

  inherit(source: string, fork: string): void {
    if (!this.holdsWebText(source)) return;
    this.chatsThatReadWeb.add(fork);
    this.save();
  }

  holdsWebText(chat: string): boolean {
    return this.chatsThatReadWeb.has(chat) || this.pastWebChats.has(chat);
  }

  readWeb(chat: string): boolean {
    return this.chatsThatReadWeb.has(chat);
  }

  watch(chat: string, rules: WebWatchRules): WebWatch {
    return {
      before: (
        tool: string,
        input: Record<string, unknown>,
        signal: AbortSignal,
      ): Promise<string | null> => {
        this.markReadWeb(chat, rules.told);
        if (tool !== "WebFetch" || this.isKnownAddress(chat, input.url, rules.typed)) {
          return Promise.resolve(null);
        }
        return this.askHuman({ chat, tool, input, signal, tier: "exec" });
      },
      after: (_tool: string, result: string): void => this.rememberAddresses(chat, result),
    };
  }

  private markReadWeb(chat: string, told: () => void): void {
    if (this.chatsThatReadWeb.has(chat)) return;
    this.chatsThatReadWeb.add(chat);
    this.granted.delete(chat);
    this.save();
    told();
  }

  private isKnownAddress(chat: string, url: unknown, typed: () => string): boolean {
    const key = addressKey(String(url ?? ""));
    if (key === null) return false;
    return Boolean(this.addressesSeen.get(chat)?.has(key)) || addressKeysIn(typed()).includes(key);
  }

  private rememberAddresses(chat: string, result: string): void {
    const seen = this.addressesSeen.get(chat) ?? new Set<string>();
    this.addressesSeen.set(chat, seen);
    for (const key of addressKeysIn(result)) seen.add(key);
    for (const oldest of seen) {
      if (seen.size <= MAX_SEEN_ADDRESSES) break;
      seen.delete(oldest);
    }
  }

  slips(): SlipMessage[] {
    return [...this.waiting.values()].map((pending) => pending.ask);
  }

  asking(chat: string): string | null {
    for (const [key, pending] of this.waiting) if (pending.chat === chat) return key;
    return null;
  }
}
