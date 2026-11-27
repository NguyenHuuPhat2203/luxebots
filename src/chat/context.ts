/**
 * Context windows = provider sessions, one per (channel, who) of the `SessionStore`. A channel
 * is a feature's id or a lobby chat's. Nothing here touches feature state or cost.
 */

import type { Brain } from "../brains/brain.ts";
import type { SessionStore } from "../brains/sessions.ts";
import { newBrainRequest } from "../core/domain.ts";
import type { UiLog } from "../core/uilog.ts";
import type { Humans } from "../orchestrator/ports.ts";
import { isAbort } from "../std/aio.ts";
import type { Background } from "../std/background.ts";
import { errorText, fixed } from "../std/compat.ts";
import type { Approvals } from "./approvals.ts";

export class Context {
  private readonly sessions: SessionStore;
  private readonly log: UiLog;
  private readonly brain: Brain;
  private readonly human: Humans;
  private readonly background: Background;
  private readonly cwd: string;
  private readonly approvals: Approvals | null;

  /** `approvals`: the tool calls a chat approved for itself are forgotten with its session (`new`). */
  constructor(
    sessions: SessionStore,
    log: UiLog,
    brain: Brain,
    human: Humans,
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

  /** Everyone with a session in the channel starts a fresh conversation next turn; history stays. */
  new(channel: string): string[] {
    this.approvals?.forget(channel);
    return this.sessions.clearAll(channel);
  }

  /** Forget history (what humans saw: the channel's UI log) and context; state and cost stay. */
  clear(channel: string): string[] {
    this.log.clear(channel);
    return this.new(channel);
  }

  /** Ask each open session to compress its window (Claude Code `/compact`). */
  compact(channel: string): string[] {
    const open = this.sessions.open(channel);
    for (const who of open) this.background.spawn(() => this.compactOne(channel, who));
    return open;
  }

  private async compactOne(channel: string, role: string): Promise<void> {
    const req = newBrainRequest({
      system_prompt: "",
      instruction: "/compact",
      cwd: this.cwd,
      max_calls: 1,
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
