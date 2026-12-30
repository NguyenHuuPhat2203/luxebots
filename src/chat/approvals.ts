/**
 * Tool calls that wait for a human before they run (`/settings approval`): each is a `tool:<id>`
 * slip of its chat, answered through the answer funnel (`ui/slips.ts`): approve it, approve the
 * tool for the rest of the chat, or deny it with a message the model reads. No time limit: a
 * call waits until it is answered, the chat is stopped, or the human types instead. Slips are
 * in memory only (a restart ends the run they belong to), and so are the grants.
 *
 * A chat that has read the web is asked more, whatever the mode (`watch`): a page can tell the
 * model what to do next. Which chats have is kept in a file, since the conversation that read
 * it is resumed after a restart.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type Approval,
  type BrainRequest,
  describe,
  needsApproval,
  type Tier,
  tierOf,
  type WebWatch,
} from "../core/domain.ts";
import type { SlipMessage, ToolData } from "../core/wire.ts";
import { readJson } from "../std/compat.ts";

/** Where the slips go: `Humans` is one. */
export interface Slips {
  slip(chat: string, kind: "tool", key: string, text: string, data: ToolData): void;
  settle(chat: string, kind: "tool", key: string, approved: boolean | null): void;
}

/** A human's answer to a waiting call. */
export interface Verdict {
  approved: boolean;
  /** why a call is denied: the model reads it */
  reason?: string;
  /** an approval for this call only, or for every call of its tool in the chat */
  scope?: "once" | "chat";
}

interface PendingCall {
  chat: string;
  tool: string;
  ask: SlipMessage;
  /**
   * null lets the call run; a text denies it with that text. `withdrawn`: the run stopped and
   * nobody answered (the slip goes away).
   */
  settle: (verdict: string | null, withdrawn?: boolean) => void;
}

const SHOWN = 2000; // characters of a call's detail the slip carries
/** The denial of a call whose run stopped; its slip goes away unanswered. */
const STOPPED = "the run was stopped";
/** Addresses a chat keeps as seen: beyond that the oldest go. */
const SEEN = 2000;

/** What a call would do, for the human: the command, the address, the file, or the task of a subagent. */
function detail(input: Record<string, unknown>): string {
  const one =
    input.command ??
    input.url ??
    input.file_path ??
    input.filePath ?? // an editor's edit tools
    input.notebook_path ??
    input.description;
  const text = typeof one === "string" ? one : describe(input);
  return text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text;
}

/** An address as two are compared: its host and path, http and https alike, without a fragment or a closing slash; null for what is none. */
function addressKey(url: string): string | null {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  } catch {
    return null;
  }
}

/** The addresses `text` holds, as `addressKey` compares them. */
function addresses(text: string): string[] {
  const found = text.match(/https?:\/\/[^\s<>"'`)\]}\\]+/g) ?? [];
  return found.flatMap((u) => addressKey(u.replace(/[.,;:!?]+$/, "")) ?? []);
}

export class Approvals {
  private readonly host: Slips;
  private readonly waiting = new Map<string, PendingCall>();
  /** chat -> the tools it approved for the rest of the chat */
  private readonly granted = new Map<string, Set<string>>();
  /** the chats that have read the web since their last fresh session (kept in `file`) */
  private readonly web: Set<string>;
  private readonly file: string | null;
  private readonly away: <T>(wait: () => Promise<T>) => Promise<T>;
  /** chat -> the addresses its web calls returned: in memory, so after a restart one is asked about again */
  private readonly seen = new Map<string, Set<string>>();

  /**
   * `file`: where the chats that have read the web are kept; null: this process only. `away`: what
   * a chat's wait for its human runs in, so its developer's place is another agent's meanwhile
   * (`Slots.away`).
   */
  constructor(
    host: Slips,
    file: string | null = null,
    away: <T>(wait: () => Promise<T>) => Promise<T> = (wait) => wait(),
  ) {
    this.host = host;
    this.file = file;
    this.away = away;
    this.web = new Set(file === null ? [] : readJson<string[]>(file, []));
  }

  private save(): void {
    if (this.file === null) return;
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify([...this.web]), "utf-8");
  }

  /** The `can_use_tool` of `chat`'s developer under `mode`. */
  gate(chat: string, mode: Approval): NonNullable<BrainRequest["canUseTool"]> {
    return (tool, input, signal, tier) =>
      this.ask(chat, mode, tool, input, signal, tier ?? tierOf(tool));
  }

  private ask(
    chat: string,
    mode: Approval,
    tool: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
    tier: Tier,
  ): Promise<string | null> {
    // a chat that has read the web runs nothing and keeps nothing unasked, whatever the mode
    const wary = (tier === "exec" || tier === "keep") && this.web.has(chat);
    return needsApproval(mode, tool, tier) || wary
      ? this.put(chat, tool, input, signal, tier)
      : Promise.resolve(null);
  }

  /** The call as a slip of `chat`, unless the chat approved its tool: what the human answers. */
  private put(
    chat: string,
    tool: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
    tier: Tier,
  ): Promise<string | null> {
    if (this.granted.get(chat)?.has(tool)) return Promise.resolve(null);
    const key = `tool:${randomBytes(4).toString("hex")}`;
    const data: ToolData = {
      tool,
      tier: tier === "exec" ? "exec" : "write",
      detail: detail(input),
    };
    const text = `Allow ${tool}?\n${data.detail}`;
    const done = Promise.withResolvers<string | null>();
    const settle = (verdict: string | null, withdrawn = false): void => {
      if (!this.waiting.delete(key)) return;
      signal.removeEventListener("abort", stopped);
      this.host.settle(chat, "tool", key, withdrawn ? null : verdict === null);
      done.resolve(verdict);
    };
    const stopped = (): void => settle(STOPPED, true);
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
    // a developer has one place, whatever number of its calls wait
    const first = ![...this.waiting.values()].some((w) => w.chat === chat);
    this.waiting.set(key, { chat, tool, ask, settle });
    signal.addEventListener("abort", stopped, { once: true });
    this.host.slip(chat, "tool", key, text, data);
    if (signal.aborted) stopped();
    return first ? this.away(() => done.promise) : done.promise;
  }

  /**
   * The human's answer to the call `key` of `chat` -> what happened, or null when no such call
   * waits. Approved for the chat: the tool runs from now on, and every call of it waiting now.
   */
  answer(chat: string, key: string, verdict: Verdict): string | null {
    const w = this.waiting.get(key);
    if (w === undefined || w.chat !== chat) return null;
    if (!verdict.approved) {
      w.settle(verdict.reason?.trim() || "the human denied it");
      return `denied ${w.tool}`;
    }
    w.settle(null);
    if (verdict.scope !== "chat") return `approved ${w.tool}`;
    const tools = this.granted.get(chat) ?? new Set<string>();
    this.granted.set(chat, tools.add(w.tool));
    for (const other of [...this.waiting.values()]) {
      if (other.chat === chat && other.tool === w.tool) other.settle(null);
    }
    return `approved ${w.tool} for this chat`;
  }

  /** The human typed `text` in `chat` (`""`: an image): the calls that wait are denied with it, so the model learns why. */
  denyForText(chat: string, text: string): void {
    this.denyAll(
      chat,
      text.trim() === ""
        ? "the human sent an image instead"
        : `the human sent a message instead: ${text}`,
    );
  }

  /** Deny every call of `chat` that waits, with `why` for the model; how many. */
  denyAll(chat: string, why: string): number {
    const mine = [...this.waiting.values()].filter((w) => w.chat === chat);
    for (const w of mine) w.settle(why);
    return mine.length;
  }

  /** `chat` forgets what it approved for the rest of the chat, and that it read the web (`/new`, `/clear`). */
  forget(chat: string): void {
    this.granted.delete(chat);
    this.seen.delete(chat);
    if (this.web.delete(chat)) this.save();
  }

  /** `chat` has read the web since its last fresh session. */
  readWeb(chat: string): boolean {
    return this.web.has(chat);
  }

  /**
   * The `web` of `chat`'s developer. A web call marks the chat as having read the web: from then
   * on what executes waits for a human whatever the mode, what the chat approved for itself
   * before is forgotten, and `told` hears of it, once. From then on too (from the start when
   * `careful`: someone other than the owner asked, or the repo is not trusted) a page is opened
   * unasked only at an address the chat's human typed (`typed`) or one of its web calls
   * returned: any other waits for a human, who reads all of it, since a secret can leave in one.
   */
  watch(
    chat: string,
    { typed, careful, told }: { typed: () => string; careful: boolean; told: () => void },
  ): WebWatch {
    return {
      before: (tool, input, signal) => {
        const wary = careful || this.web.has(chat);
        if (!this.web.has(chat)) {
          this.web.add(chat);
          this.granted.delete(chat);
          this.save();
          told();
        }
        if (tool !== "WebFetch" || !wary) return Promise.resolve(null);
        const key = addressKey(String(input.url ?? ""));
        if (key !== null && (this.seen.get(chat)?.has(key) || addresses(typed()).includes(key))) {
          return Promise.resolve(null);
        }
        return this.put(chat, tool, input, signal, "exec");
      },
      after: (_tool, result) => {
        const seen = this.seen.get(chat) ?? new Set<string>();
        this.seen.set(chat, seen);
        for (const key of addresses(result)) seen.add(key);
        // ponytail: the oldest go first, whatever was opened; a real LRU if a chat ever needs it
        for (const old of seen) {
          if (seen.size <= SEEN) break;
          seen.delete(old);
        }
      },
    };
  }

  /** The calls waiting, as slips (`GET /api/slips`). */
  slips(): SlipMessage[] {
    return [...this.waiting.values()].map((w) => w.ask);
  }

  /** The key of the call `chat` has waited on longest, or null: what `/approve` with no id answers. */
  asking(chat: string): string | null {
    for (const [key, w] of this.waiting) if (w.chat === chat) return key;
    return null;
  }
}
