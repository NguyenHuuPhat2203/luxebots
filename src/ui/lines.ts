/** What a chat window shows of the channel's messages: `Lines` turns them into text. */
import { SNIPPET } from "../brain.ts";
import { fixed } from "../compat.ts";
import type { AskMsg, ChannelMsg, TraceInput } from "../wire.ts";

/** The messages of the channel that no log keeps: the UI only needs to see them go by. */
export const LIVE = ["state", "decision", "reset", "connections", "turn", "job"];

/**
 * One chat's messages -> text for a plain chat window. Follows the chat plus every
 * feature that answers to it (`follow`; a `state` message names the chat a feature
 * belongs to, so one started or decided this turn joins in).
 *
 * The chat's own agent (the developer) shows in full: `delta` streams its words; the
 * `text` block that follows them is the same words again, shown only when nothing
 * streamed (one-liners, FakeBrain); a tool call's JSON deltas are skipped, the
 * `tool_use` marker says it better. A feature agent shows like an omp subagent: one line
 * when it starts, one when it ends (tools, cost, time), then its gate slip once; its
 * words, tools and diffs live in the web UI's run cards. Subagent steps (`parent`) are
 * skipped. With `box` the slips are also kept for the caller to `takeAsks` and put to the
 * editor's question picker. `usage` = the chat's last result cost dict (tokens for the
 * editor). Tools in `drawn` (the editor's, lent this turn) get no marker: the editor
 * runs and draws those calls itself, a marker would show each one twice.
 */
export class Lines {
  readonly chat: string;
  readonly box: boolean;
  readonly drawn: ReadonlySet<string>;
  private last: TraceInput = {};
  private readonly followed: Set<string>;
  private readonly slips: AskMsg[] = [];
  private streamed = false;
  private open = false; // the last emitted text left its line unterminated
  private runs = new Map<string, number>(); // running feature agent -> tool calls

  constructor(
    fids: Iterable<string>,
    chat = "",
    box = false,
    drawn: ReadonlySet<string> = new Set(),
  ) {
    this.followed = new Set(fids);
    this.chat = chat;
    this.box = box;
    this.drawn = drawn;
  }

  /** The features it follows. */
  get fids(): ReadonlySet<string> {
    return this.followed;
  }

  /** The last result cost the chat's agent reported (tokens, for the editor). */
  get usage(): TraceInput {
    return this.last;
  }

  /** The slips kept for the editor's picker, not yet taken. */
  get asks(): readonly AskMsg[] {
    return this.slips;
  }

  /** Follow a feature too (it answers to this chat). */
  follow(fid: string): void {
    this.followed.add(fid);
  }

  /** The slips kept so far, and no longer kept. */
  takeAsks(): AskMsg[] {
    return this.slips.splice(0);
  }

  /** A slip to put to the picker again (a rejection asks for its reason, or the gate is still waiting). */
  requeue(ask: AskMsg): void {
    this.slips.push(ask);
  }

  call(msg: ChannelMsg): string | null {
    const s = this.line(msg);
    if (s) this.open = !s.endsWith("\n");
    return s;
  }

  private line(msg: ChannelMsg): string | null {
    const fid = msg.feature_id;
    const own = fid === this.chat;
    if (msg.type === "state" && msg.chat === this.chat) this.followed.add(fid);
    if (msg.type === "trace" && own && msg.kind === "result" && (msg.parent ?? null) === null) {
      this.last = msg.input ?? {};
    }
    if (!(own || this.followed.has(fid)) || msg.type === "human" || LIVE.includes(msg.type)) {
      return null;
    }
    if (msg.type === "ask") {
      const task = msg.task_id ? ` · task ${msg.task_id}` : "";
      const slip = `\n\n**Gate \`${msg.gate}\` · ${fid}${task}**\n${msg.text}\n`;
      if (this.box) {
        this.slips.push(msg);
        return slip;
      }
      return `${slip}\nReply here to approve it or say what to change, or \`/approve ${fid}\` · \`/reject ${fid} <what to change>\`.\n`;
    }
    if (msg.type === "notify") {
      // a line in italics; a command's list stays markdown
      const text = msg.text ?? "";
      return text.includes("\n") ? `\n${text}\n` : `\n*${text}*\n`;
    }
    if (msg.type !== "trace" || (msg.parent ?? null) !== null) return null;
    if (!own) return this.featureAgent(fid, msg);
    const kind = msg.kind;
    if (kind === "rate_limit") return null; // sidebar quota only; never ends a streamed block
    if (kind === "delta") {
      const flags = msg.input ?? {};
      if (flags.json) return null; // a tool call's arguments
      if (flags.thinking) return null; // the model's thinking is for the web UI, start of it too
      if (flags.start) return this.open && (msg.tool ?? null) === null ? "\n" : null; // new block
      this.streamed = true;
      return msg.text ?? null;
    }
    if (kind === "text" && msg.input?.thinking) return null;
    const streamed = this.streamed;
    this.streamed = false;
    if (kind === "text") return streamed ? null : `\n${msg.text}\n`;
    if (kind === "tool_use") {
      // the log keeps a call's text whole; a chat app gets a line of it
      const text = (msg.text ?? "").slice(0, SNIPPET);
      return this.drawn.has(msg.tool ?? "") ? null : `\n\`⌁ ${msg.tool} ${text}\`\n`;
    }
    if (kind === "result") return `\n\n_${msg.role} · ${msg.text}_\n`;
    return null;
  }

  private featureAgent(fid: string, msg: Extract<ChannelMsg, { type: "trace" }>): string | null {
    const kind = msg.kind;
    const run = `${fid}\u0000${msg.role}`;
    if (kind === "rate_limit" || kind === "task") return null;
    let start: string | null = null;
    if (!this.runs.has(run)) {
      this.runs.set(run, 0);
      start = `\n▸ **${msg.role}** · ${fid}\n`;
    }
    if (kind === "tool_use") this.runs.set(run, (this.runs.get(run) ?? 0) + 1);
    if (kind !== "result") return start;
    const tools = this.runs.get(run) ?? 0;
    this.runs.delete(run);
    const c = msg.input ?? {};
    const bits = [`${tools} tools`, `$${fixed(c.cost_usd ?? 0, 3)}`];
    if (c.duration_ms) bits.push(`${fixed(c.duration_ms / 1000, 0)}s`);
    const mark = c.is_error ? "✗" : "✓";
    return `${start ?? ""}${mark} ${msg.role} · ${fid} · ${bits.join(" · ")}\n`;
  }
}
