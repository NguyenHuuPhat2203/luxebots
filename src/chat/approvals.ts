/**
 * Tool calls that wait for a human before they run (`/settings approval`): each is a `tool:<id>`
 * slip of its chat, answered through the answer funnel (`ui/slips.ts`): approve it, approve the
 * tool for the rest of the chat, or deny it with a message the model reads. No time limit: a
 * call waits until it is answered, the chat is stopped, or the human types instead. Slips are
 * in memory only (a restart ends the run they belong to), and so are the grants.
 */
import { randomBytes } from "node:crypto";
import {
  type Approval,
  type BrainRequest,
  describe,
  needsApproval,
  type Tier,
  tierOf,
} from "../core/domain.ts";
import type { SlipMsg, ToolData } from "../core/wire.ts";

/** Where the slips go: `Humans` is one. */
export interface Slips {
  slip(chat: string, kind: "tool", key: string, text: string, data: ToolData): void;
  settle(chat: string, key: string, approved: boolean | null): void;
}

/** A human's answer to a waiting call. */
export interface Verdict {
  approved: boolean;
  /** why a call is denied: the model reads it */
  reason?: string;
  /** an approval for this call only, or for every call of its tool in the chat */
  scope?: "once" | "chat";
}

interface Waiting {
  chat: string;
  tool: string;
  ask: SlipMsg;
  /**
   * null lets the call run; a text denies it with that text. `withdrawn`: the run stopped and
   * nobody answered (the slip goes away).
   */
  settle: (verdict: string | null, withdrawn?: boolean) => void;
}

const SHOWN = 2000; // characters of a call's detail the slip carries
/** The denial of a call whose run stopped; its slip goes away unanswered. */
const STOPPED = "the run was stopped";

/** What a call would do, for the human: the command, the file, or the task of a subagent. */
function detail(input: Record<string, unknown>): string {
  const one =
    input.command ??
    input.file_path ??
    input.filePath ?? // an editor's edit tools
    input.notebook_path ??
    input.description;
  const text = typeof one === "string" ? one : describe(input);
  return text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text;
}

export class Approvals {
  private readonly host: Slips;
  private readonly waiting = new Map<string, Waiting>();
  /** chat -> the tools it approved for the rest of the chat */
  private readonly granted = new Map<string, Set<string>>();

  constructor(host: Slips) {
    this.host = host;
  }

  /** The `can_use_tool` of `chat`'s developer under `mode`. */
  gate(chat: string, mode: Approval): NonNullable<BrainRequest["can_use_tool"]> {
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
    if (!needsApproval(mode, tool, tier) || this.granted.get(chat)?.has(tool)) {
      return Promise.resolve(null);
    }
    const key = `tool:${randomBytes(4).toString("hex")}`;
    const data: ToolData = {
      tool,
      tier: tier === "write" ? "write" : "exec",
      detail: detail(input),
    };
    const text = `Allow ${tool}?\n${data.detail}`;
    const done = Promise.withResolvers<string | null>();
    const settle = (verdict: string | null, withdrawn = false): void => {
      if (!this.waiting.delete(key)) return;
      signal.removeEventListener("abort", stopped);
      this.host.settle(chat, key, withdrawn ? null : verdict === null);
      done.resolve(verdict);
    };
    const stopped = (): void => settle(STOPPED, true);
    const ask: SlipMsg = {
      type: "ask",
      kind: "tool",
      key,
      channel: chat,
      gate: null,
      text,
      task_id: null,
      data,
    };
    this.waiting.set(key, { chat, tool, ask, settle });
    signal.addEventListener("abort", stopped, { once: true });
    this.host.slip(chat, "tool", key, text, data);
    if (signal.aborted) stopped();
    return done.promise;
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

  /** Deny every call of `chat` that waits, with `why` for the model; how many. */
  denyAll(chat: string, why: string): number {
    const mine = [...this.waiting.values()].filter((w) => w.chat === chat);
    for (const w of mine) w.settle(why);
    return mine.length;
  }

  /** `chat` forgets what it approved for the rest of the chat (`/new`, `/clear`). */
  forget(chat: string): void {
    this.granted.delete(chat);
  }

  /** The calls waiting, as slips (`GET /api/slips`). */
  slips(): SlipMsg[] {
    return [...this.waiting.values()].map((w) => w.ask);
  }

  /** The key of the call `chat` has waited on longest, or null: what `/approve` with no id answers. */
  asking(chat: string): string | null {
    for (const [key, w] of this.waiting) if (w.chat === chat) return key;
    return null;
  }
}
