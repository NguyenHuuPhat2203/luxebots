/**
 * Context windows = Claude sessions, one per (channel, role). A channel is a feature id
 * or "" for the lobby. Nothing here touches feature state or cost.
 */
import { isAbort } from "./aio.ts";
import type { Approvals } from "./approvals.ts";
import type { Background } from "./background.ts";
import type { Brain } from "./brain.ts";
import { errorText, fixed } from "./compat.ts";
import { newBrainRequest, type Role } from "./domain.ts";
import type { HumanChannel } from "./orchestrator/ports.ts";
import type { SessionStore } from "./sessions.ts";
import type { UiLog } from "./uilog.ts";

export class Context {
  private readonly sessions: SessionStore;
  private readonly log: UiLog;
  private readonly brain: Brain;
  private readonly human: HumanChannel;
  private readonly background: Background;
  private readonly cwd: string;
  private readonly approvals: Approvals | null;

  /** `approvals`: the tool calls a chat approved for itself are forgotten with its session (`new`). */
  constructor(
    sessions: SessionStore,
    log: UiLog,
    brain: Brain,
    human: HumanChannel,
    background: Background,
    cwd?: string,
    approvals: Approvals | null = null,
  ) {
    this.sessions = sessions;
    this.log = log;
    this.brain = brain;
    this.human = human;
    this.background = background;
    this.cwd = cwd ?? process.cwd();
    this.approvals = approvals;
  }

  /** Every role starts a fresh conversation next turn; history stays. */
  new(channel: string): Role[] {
    this.approvals?.forget(channel);
    return this.sessions.clearAll(channel);
  }

  /** Forget history (what humans saw) and context; state and cost stay. */
  clear(channel: string): Role[] {
    this.log.clear(channel);
    return this.new(channel);
  }

  /** Ask each open session to compress its window (Claude Code `/compact`). */
  compact(channel: string): Role[] {
    const roles = this.sessions.roles(channel);
    for (const r of roles) this.background.spawn(() => this.compactOne(channel, r));
    return roles;
  }

  private async compactOne(channel: string, role: Role): Promise<void> {
    const req = newBrainRequest({
      system_prompt: "",
      instruction: "/compact",
      cwd: this.cwd,
      max_turns: 1,
      session_id: this.sessions.get(channel, role),
    });
    try {
      const result = await this.brain.run(req);
      this.sessions.set(channel, role, result.session_id);
      await this.human.notify(
        channel,
        `${role}: context compacted ($${fixed(result.cost_usd, 3)})`,
      );
    } catch (e) {
      if (isAbort(e)) throw e;
      await this.human.notify(channel, `${role}: compact failed: ${errorText(e)}`);
    }
  }
}
