import { fmtDur } from "../blocks.ts";
import { slipId } from "../slips.ts";
import { agentName, resultInput, subagentState } from "../feed.ts";
import type { ChannelMsg } from "../../../src/core/wire.ts";
import type { Trace } from "../types.ts";

export type Icon = "wait" | "error" | "think" | "done";
/** Line under the name tag. `since` (ms epoch): ticking `· 12s`; `fade`: shown briefly, then gone. */
export type Label = { text: string; since?: number; fade?: boolean };

/** What a figure should do next. Durations/paths are the stage's business. */
export type Action =
  | { kind: "enter" }
  | { kind: "leave" }
  | { kind: "fetch" } // walk to the shelf, bring a book back, read it
  | { kind: "read" }
  | { kind: "write" }
  | { kind: "type" }
  | { kind: "gate" } // carry a paper to the meeting table and wait for the human
  | { kind: "release"; approved: boolean }
  | { kind: "say"; text: string }
  | { kind: "idle"; on: boolean } // stand up beside the desk / sit back down
  | { kind: "status"; icon: Icon | null } // the one marker above the head (on change only)
  | { kind: "label"; label: Label | null }; // the line under the name tag (on change only)

export type Cue = { fig: string; role: string; sub: boolean; action: Action };

/** A role with no trace for this long (nothing in flight, no gate) stands up. */
const IDLE_MS = 20_000;
/** A path becomes its basename; anything else its first line, trimmed. */
const short = (s: string) => {
  s = s.trim().split("\n")[0];
  if (/^[^\s]*[\\/][^\s]*$/.test(s))
    s =
      s
        .replace(/[\\/]+$/, "")
        .split(/[\\/]/)
        .pop() || s;
  return s.length > 24 ? `${s.slice(0, 23)}…` : s;
};

const FETCH: Record<string, true> = Object.fromEntries(
  [
    "Read",
    "Glob",
    "Grep",
    "WebFetch",
    "WebSearch",
    "read_file",
    "file_search",
    "grep_search",
    "semantic_search",
    "list_dir",
    "search_workspace_symbols",
    "view_image",
    "get_errors",
    "get_changed_files",
    "fetch_webpage",
  ].map((k) => [k, true as const]),
);
const WRITE: Record<string, true> = Object.fromEntries(
  [
    "Edit",
    "Write",
    "NotebookEdit",
    "replace_string_in_file",
    "multi_replace_string_in_file",
    "insert_edit_into_file",
    "apply_patch",
    "create_file",
    "create_directory",
    "edit_notebook_file",
    "vscode_edit",
    "vscode_write",
  ].map((k) => [k, true as const]),
);
/** Which role a gate's slip walks to (`GATES` of src/orchestrator/state.ts are its keys; a test compares them). */
export const GATE_ROLE: Record<string, string> = {
  spec: "business-analyst",
  plan: "tech-lead",
  change: "software-engineer",
  bugs: "quality-assurance",
  done: "devops-engineer",
};
/** A slip waiting for the human: its channel, its `slipId` (a gate's tasks and a chat's changes are told apart by key) and the desk it sits at. */
type Open = { fid: string; slip: string; role: string };
/** What the director knows about one figure (role, or `sub:<call>`). */
type Fig = {
  role: string;
  sub: boolean;
  inflight: Map<string, { tool: string; text: string; at: number; fid: string }>; // tool_use without its tool_result yet
  thinking: boolean; // deltas stream
  chat: string; // channel of its last trace: whose turn its "thinking" belongs to, where a subagent runs
  err: "tool" | "turn" | null; // "tool": until the next tool_use/diff; "turn": until the next trace
  done: boolean; // last turn ended fine
  summary: string | null; // `$0.04 · 31s` after a turn
  progress: string | null; // subagent: last `task` text
  last: number; // time of the last trace; 0 = none yet
  idle: boolean;
  icon: Icon | null; // what was last emitted
  labelKey: string; // likewise
};

/** Incremental state the director keeps between batches. Time only enters as the `now` argument. */
export class Director {
  private calls = new Map<string, string>(); // Agent call id → subagent role
  private owners = new Map<string, string>(); // Agent call id → figure that called it
  private open: Open[] = []; // slips waiting for the human, oldest first
  private figs = new Map<string, Fig>();

  /** Turn a batch of new messages into cues, in order. Pure apart from this object's memory. */
  direct(batch: ChannelMsg[], now = Date.now()): Cue[] {
    const out: Cue[] = [];
    for (const m of batch) {
      if (m.type === "trace") this.trace(m, out, now);
      else if (m.type === "ask") {
        // a gate goes to its gate's desk; a change or a tool call is the chat's developer's
        const role =
          m.kind === "gate" ? (GATE_ROLE[m.gate] ?? "business-analyst") : "software-engineer";
        const slip = slipId(m);
        // one slip, one paper: the same slip put up again (a change, after a turn) is the one already open
        if (this.open.some((g) => g.slip === slip)) continue;
        // one figure holds one paper: a second slip for the same role waits behind it
        if (!this.open.some((g) => g.role === role))
          out.push({ fig: role, role, sub: false, action: { kind: "gate" } });
        this.open.push({ fid: m.channel, slip, role });
        this.settle(role, now, out);
      } else if (m.type === "decision") {
        const g = this.open.find((o) => o.slip === slipId(m));
        if (g) this.close(g, m.approved, out, now);
      } else if (m.type === "state") {
        if (m.state === "halted" || m.state === "declined") this.closeAll(m.channel, out, now); // nobody can decide its gates now
      } else if (m.type === "reset") this.closeAll(m.channel, out, now);
      else if (m.type === "turn" && !m.running) this.endTurn(m.channel, out);
    }
    return out;
  }

  /** Time-driven cues: roles that went quiet stand up. Call about once a second. */
  tick(now = Date.now()): Cue[] {
    const out: Cue[] = [];
    for (const [id, f] of this.figs) {
      if (
        f.sub ||
        f.idle ||
        !f.last ||
        now - f.last < IDLE_MS ||
        f.inflight.size ||
        this.open.some((o) => o.role === f.role)
      )
        continue;
      f.idle = true;
      f.thinking = false; // no delta for that long: stalled, not thinking
      out.push({ fig: id, role: f.role, sub: false, action: { kind: "idle", on: true } });
      this.sync(id, f, out);
    }
    return out;
  }

  /** Desk roles count as quiet from `now` until they act, so standing always means idle:
   *  a role that never worked since the page opened stands up like one that went quiet. */
  seat(roles: string[], now = Date.now()) {
    for (const r of roles) this.fig(r, r, false).last ||= now;
  }

  /** Gate decided: its figure walks back to the desk unless another gate still waits on it. */
  private close(g: Open, approved: boolean, out: Cue[], now: number) {
    this.open.splice(this.open.indexOf(g), 1);
    if (!this.open.some((o) => o.role === g.role))
      out.push({ fig: g.role, role: g.role, sub: false, action: { kind: "release", approved } });
    this.settle(g.role, now, out);
  }

  private closeAll(fid: string, out: Cue[], now: number) {
    for (const g of this.open.filter((o) => o.fid === fid)) this.close(g, false, out, now);
  }

  /** A chat's turn ended (done, stopped or failed). An aborted turn sends no `tool_result`, so what it left open on a
   *  figure ends here, as a `result` would end it; the subagents of that chat walk out. */
  private endTurn(chat: string, out: Cue[]) {
    for (const [id, f] of [...this.figs]) {
      if (f.sub) {
        if (f.chat === chat) this.leave(id.slice(4), false, out);
        continue;
      }
      for (const [call, c] of f.inflight) if (c.fid === chat) f.inflight.delete(call);
      if (f.chat === chat) f.thinking = false;
      this.sync(id, f, out);
    }
  }

  /** A gate opened or closed on a role: restart its quiet timer and refresh its marker. */
  private settle(role: string, now: number, out: Cue[]) {
    const f = this.fig(role, role, false);
    f.last = now;
    f.idle = false; // the gate cue itself walks the figure; no separate sit-down
    this.sync(role, f, out);
  }

  private fig(id: string, role: string, sub: boolean): Fig {
    let f = this.figs.get(id);
    if (!f) {
      f = {
        role,
        sub,
        inflight: new Map(),
        thinking: false,
        chat: "",
        err: null,
        done: false,
        summary: null,
        progress: null,
        last: 0,
        idle: false,
        icon: null,
        labelKey: "null",
      };
      this.figs.set(id, f);
    }
    return f;
  }

  /** Emit the marker and the label if they changed. Priority: waiting > error > thinking > done. */
  private sync(id: string, f: Fig, out: Cue[]) {
    const icon: Icon | null =
      !f.sub && this.open.some((o) => o.role === f.role)
        ? "wait"
        : f.err
          ? "error"
          : f.thinking && !f.inflight.size
            ? "think"
            : f.done
              ? "done"
              : null;
    if (icon !== f.icon) {
      f.icon = icon;
      out.push({ fig: id, role: f.role, sub: f.sub, action: { kind: "status", icon } });
    }
    let label: Label | null = null;
    const c = f.sub ? undefined : [...f.inflight.values()].at(-1);
    if (f.sub) label = f.progress ? { text: f.progress } : null;
    else if (c) label = { text: `${c.tool} ${c.text}`.trim(), since: c.at };
    else if (f.summary) label = { text: f.summary, fade: true };
    const key = JSON.stringify(label);
    if (key !== f.labelKey) {
      f.labelKey = key;
      out.push({ fig: id, role: f.role, sub: f.sub, action: { kind: "label", label } });
    }
  }

  /** The subagent run ends: it walks out (showing an error mark first if it failed). */
  private leave(call: string, failed: boolean, out: Cue[]) {
    const id = `sub:${call}`,
      // biome-ignore lint/style/noNonNullAssertion: a subagent ends after its Agent call, which recorded its name
      role = this.calls.get(call)!;
    const f = this.fig(id, role, true);
    if (failed) {
      const ownerId = this.owners.get(call) ?? "";
      const owner = this.figs.get(ownerId);
      if (owner) {
        owner.err = "tool";
        this.sync(ownerId, owner, out);
      }
      f.err = "tool";
    }
    this.sync(id, f, out);
    out.push({ fig: id, role, sub: true, action: { kind: "leave" } });
    this.figs.delete(id);
  }

  private trace(m: Trace, out: Cue[], now: number) {
    if (m.kind === "rate_limit") return;
    if (m.kind === "task") {
      if (!m.call || !this.calls.has(m.call)) return;
      const state = subagentState(m);
      if (state !== "running") this.leave(m.call, state !== "done", out);
      else if (m.text) {
        // biome-ignore lint/style/noNonNullAssertion: a task line follows its Agent call, which recorded the name
        const f = this.fig(`sub:${m.call}`, this.calls.get(m.call)!, true);
        f.chat = m.channel;
        f.progress = m.text;
        out.push({
          fig: `sub:${m.call}`,
          role: f.role,
          sub: true,
          action: { kind: "say", text: m.text },
        });
        this.sync(`sub:${m.call}`, f, out);
      }
      return;
    }
    const subRole = m.parent ? this.calls.get(m.parent) : undefined;
    const fig = m.parent ? `sub:${m.parent}` : m.role;
    const role = subRole ?? m.role;
    const sub = !!m.parent;
    if (m.parent && !subRole) return; // step of an unknown subagent
    if (m.kind === "result" && sub) return;
    const cue = (action: Action) => out.push({ fig, role, sub, action });

    // a trace is activity: sit back down, drop what the last turn left on the figure
    const f = this.fig(fig, role, sub);
    f.chat = m.channel;
    f.last = now;
    if (f.idle) {
      f.idle = false;
      cue({ kind: "idle", on: false });
    }
    if (m.kind !== "result") {
      f.done = false;
      f.summary = null;
      if (f.err === "turn") f.err = null;
    }

    switch (m.kind) {
      case "delta":
        f.thinking = f.inflight.size === 0; // a running tool means the model is not the one working
        break;
      case "text":
        if (m.input?.thinking) break; // the model's kept thinking is not for the figure to say
        f.thinking = false;
        cue({ kind: "say", text: m.text });
        break;
      case "tool_use": {
        const tool = m.tool ?? "";
        f.thinking = false;
        f.err = null;
        f.inflight.set(m.call ?? `#${f.inflight.size}`, {
          tool,
          text: short(m.text),
          at: now,
          fid: m.channel,
        });
        if (tool === "Agent" && m.call) {
          const name = agentName(m);
          this.calls.set(m.call, name);
          this.owners.set(m.call, fig);
          cue({ kind: "type" });
          out.push({ fig: `sub:${m.call}`, role: name, sub: true, action: { kind: "enter" } });
        } else if (FETCH[tool]) cue({ kind: "fetch" });
        else if (WRITE[tool]) cue({ kind: "write" });
        else cue({ kind: "type" });
        break;
      }
      case "diff": {
        // the server sends a diff instead of the tool_result of an edit
        if (m.call && f.inflight.has(m.call)) f.inflight.delete(m.call);
        else {
          const edit = [...f.inflight].findLast(([, c]) => WRITE[c.tool]) ?? [...f.inflight].at(-1);
          if (edit) f.inflight.delete(edit[0]);
        }
        f.thinking = false;
        f.err = null;
        cue({ kind: "write" });
        break;
      }
      case "tool_result": {
        const res = resultInput(m);
        if (m.call) f.inflight.delete(m.call);
        if (res.is_error) f.err = "tool";
        if (
          !m.parent &&
          m.call &&
          this.calls.has(m.call) &&
          subagentState(undefined, m) !== "running"
        )
          this.leave(m.call, false, out);
        break;
      }
      case "result": {
        const res = resultInput(m);
        f.inflight.clear();
        f.thinking = false;
        if (res.is_error) f.err = "turn";
        else f.done = true;
        f.summary = `$${(res.cost_usd ?? 0).toFixed(2)} · ${fmtDur(res.duration_ms ?? 0)}`;
        break;
      }
    }
    this.sync(fig, f, out);
  }
}
