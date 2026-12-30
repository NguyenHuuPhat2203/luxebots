import { sessionName } from "../agents/agents.ts";
import { AsideAgent } from "../agents/lobby_agents.ts";
import type { Brain } from "../brains/brain.ts";
import { isClaudeSession, type SessionStore } from "../brains/sessions.ts";
import {
  type AgentAssignment,
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  newAgentTask,
  Role,
  type SessionFork,
} from "../core/domain.ts";
import type { Settings } from "../core/settings.ts";
import { isAbort } from "../std/aio.ts";
import { errorText } from "../std/errors.ts";
import { isDir } from "../std/files.ts";
import { decimals } from "../std/text.ts";
import { runOfRole } from "./message_routing.ts";
import type { Rewinds } from "./rewinds.ts";
import { modelFor, policyOf, type Seat } from "./seats.ts";

const ASIDE_LIMITS = { maxCalls: 10, maxBudgetUsd: 0.25 } as const;

const ASIDE_USAGE: string =
  "/btw <question>: ask something on the side; the chat's developer never sees it or the answer";

const COST_DECIMALS: number = 3;

export interface SideQuestionDependencies {
  readonly brain: Brain;
  readonly sessions: SessionStore;
  readonly rewinds: Pick<Rewinds, "copyOf">;
  readonly settings: Pick<Settings, "role" | "cacheTtl">;
  readonly human: {
    notify(chat: string, text: string): Promise<void>;
    aside(chat: string, text: string): Promise<void>;
  };
  readonly recent: ((chat: string) => string) | null;
  readonly cwd: string;
  readonly folderOf: (chat: string) => string;
}

export interface SideQuestion {
  readonly chat: string;
  readonly question: string;
  readonly seat: Seat | null;
}

export class SideQuestions {
  private readonly dependencies: SideQuestionDependencies;

  constructor(dependencies: SideQuestionDependencies) {
    this.dependencies = dependencies;
  }

  async answer(asked: SideQuestion, signal: AbortSignal): Promise<void> {
    const { chat, question } = asked;
    const { human } = this.dependencies;
    if (question === "") {
      await human.notify(chat, ASIDE_USAGE);
      return;
    }
    const { agent, task } = this.prepare(asked);
    try {
      const done = await agent.run(task, undefined, signal);
      await human.aside(
        chat,
        `btw: ${question}\n\n${done.output}\n\n($${decimals(done.costUsd, COST_DECIMALS)})`,
      );
    } catch (error) {
      if (isAbort(error)) throw error;
      await human.notify(chat, `btw failed: ${errorText(error)}`);
    }
  }

  private prepare({ chat, question, seat }: SideQuestion): {
    agent: AsideAgent;
    task: AgentAssignment;
  } {
    const { brain, sessions, settings, recent, cwd, folderOf } = this.dependencies;
    const policy = policyOf(seat);
    const copy = this.sessionCopy(chat, seat);
    const lines = copy === null ? (recent?.(chat) ?? "") : "";
    const folder = folderOf(chat);
    const task = newAgentTask({
      channel: chat,
      instruction:
        lines === "" ? question : `The chat so far:\n\n${lines}\n\nThe side question: ${question}`,
      cwd: isDir(folder) ? folder : cwd,
      ...modelFor(
        seat,
        runOfRole(settings, String(Role.SOFTWARE_ENGINEER), {
          model: DEFAULT_MODEL,
          effort: DEFAULT_EFFORT,
        }),
      ),
    });
    const agent = new AsideAgent(brain, sessions, {
      ...ASIDE_LIMITS,
      copy,
      seat,
      confined: policy.confined,
      kit: policy.kit,
      cacheTtl: settings.cacheTtl(),
    });
    return { agent, task };
  }

  private sessionCopy(chat: string, seat: Seat | null): SessionFork | null {
    const { sessions, rewinds } = this.dependencies;
    const speaker = sessionName(String(Role.SOFTWARE_ENGINEER), seat);
    const own = sessions.get(chat, speaker);
    const found: SessionFork | null =
      own === null ? rewinds.copyOf(chat, speaker) : { session: own, messageId: null };
    return found !== null && isClaudeSession(found.session) ? found : null;
  }
}
