/** What a chat window shows of the channel's messages: `Lines` turns them into text. */
import { type Json, pyRound } from "../compat.ts";
import type { RunCost } from "../domain.ts";

/** The messages of the channel that no log keeps: the UI only needs to see them go by. */
export const LIVE = ["state", "decision", "reset", "connections"];

/** A message of the channel: the fields the UI reads are named, what else a message carries is not. */
export interface Msg {
  type: string;
  feature_id: string;
  kind?: string;
  text?: string;
  tool?: string | null;
  role?: string;
  parent?: string | null;
  chat?: string | null;
  input?: Json | null;
  task_id?: string | null;
  gate?: string;
  data?: Json | null;
  id?: number;
  rejecting?: boolean;
  [field: string]: unknown;
}

/**
 * One chat's messages -> text for a plain chat window. Follows the chat plus every
 * feature that answers to it (`fids`; a `state` message names the chat a feature
 * belongs to, so one started or decided this turn joins in).
 *
 * The chat's own agent (the developer) shows in full: `delta` streams its words; the
 * `text` block that follows them is the same words again, shown only when nothing
 * streamed (one-liners, FakeBrain); a tool call's JSON deltas are skipped, the
 * `tool_use` marker says it better. A feature agent shows like an omp subagent: one line
 * when it starts, one when it ends (tools, cost, time), then its gate slip once; its
 * words, tools and diffs live in the web UI's run cards. Subagent steps (`parent`) are
 * skipped. With `box` the slips are also kept in `asks` for the caller to put to the
 * editor's question picker. `usage` = the chat's last result cost dict (tokens for the
 * editor). Tools in `drawn` (the editor's, lent this turn) get no marker: the editor
 * runs and draws those calls itself, a marker would show each one twice.
 */
export class Lines {
  fids: Set<string>;
  readonly chat: string;
  readonly box: boolean;
  readonly drawn: ReadonlySet<string>;
  asks: Msg[] = [];
  usage: Partial<RunCost> = {};
  private streamed = false;
  private open = false; // the last emitted text left its line unterminated
  private runs = new Map<string, number>(); // running feature agent -> tool calls

  constructor(fids: Set<string>, chat = "", box = false, drawn: ReadonlySet<string> = new Set()) {
    this.fids = fids;
    this.chat = chat;
    this.box = box;
    this.drawn = drawn;
  }

  call(msg: Msg): string | null {
    const s = this.line(msg);
    if (s) this.open = !s.endsWith("\n");
    return s;
  }

  private line(msg: Msg): string | null {
    const fid = msg.feature_id ?? "";
    const own = fid === this.chat;
    if (msg.type === "state" && msg.chat === this.chat) this.fids.add(fid);
    if (own && msg.kind === "result" && (msg.parent ?? null) === null) {
      this.usage = (msg.input ?? {}) as Partial<RunCost>;
    }
    if (!(own || this.fids.has(fid)) || msg.type === "human" || LIVE.includes(msg.type)) {
      return null;
    }
    if ((msg.parent ?? null) !== null) return null;
    if (msg.type === "ask") {
      const task = msg.task_id ? ` · task ${msg.task_id}` : "";
      const slip = `\n\n**Gate \`${msg.gate}\` · ${fid}${task}**\n${msg.text}\n`;
      if (this.box) {
        this.asks.push(msg);
        return slip;
      }
      return `${slip}\nReply here to approve it or say what to change, or \`/approve ${fid}\` · \`/reject ${fid} <what to change>\`.\n`;
    }
    if (msg.type === "notify") {
      // a line in italics; a command's list stays markdown
      const text = msg.text ?? "";
      return text.includes("\n") ? `\n${text}\n` : `\n*${text}*\n`;
    }
    if (!own) return this.featureAgent(fid, msg);
    const kind = msg.kind;
    if (kind === "rate_limit") return null; // sidebar quota only; never ends a streamed block
    if (kind === "delta") {
      const flags: Json = msg.input ?? {};
      if (flags.json) return null; // a tool call's arguments
      if (flags.start) return this.open && (msg.tool ?? null) === null ? "\n" : null; // new block
      this.streamed = true;
      return msg.text ?? null;
    }
    const streamed = this.streamed;
    this.streamed = false;
    if (kind === "text") return streamed ? null : `\n${msg.text}\n`;
    if (kind === "tool_use") {
      return this.drawn.has(msg.tool ?? "") ? null : `\n\`⌁ ${msg.tool} ${msg.text}\`\n`;
    }
    if (kind === "result") return `\n\n_${msg.role} · ${msg.text}_\n`;
    return null;
  }

  private featureAgent(fid: string, msg: Msg): string | null {
    const kind = msg.kind;
    const run = `${fid}\u0000${msg.role}`;
    if (kind === "rate_limit" || kind === "task") return null;
    let start: string | null = null;
    if (!this.runs.has(run)) {
      this.runs.set(run, 0);
      start = `\n▸ **${msg.role}** · ${fid}\n`;
    }
    if (kind === "tool_use") this.runs.set(run, (this.runs.get(run) as number) + 1);
    if (kind !== "result") return start;
    const tools = this.runs.get(run) as number;
    this.runs.delete(run);
    const c = (msg.input ?? {}) as Partial<RunCost>;
    const bits = [`${tools} tools`, `$${pyRound(c.cost_usd ?? 0, 3).toFixed(3)}`];
    if (c.duration_ms) bits.push(`${pyRound(c.duration_ms / 1000).toFixed(0)}s`);
    const mark = c.is_error ? "✗" : "✓";
    return `${start ?? ""}${mark} ${msg.role} · ${fid} · ${bits.join(" · ")}\n`;
  }
}
