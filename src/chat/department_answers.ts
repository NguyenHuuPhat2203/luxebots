import { DepartmentAgent, DeskAgent } from "../agents/lobby_agents.ts";
import type { Roster } from "../agents/roster.ts";
import type { Brain } from "../brains/brain.ts";
import type { SessionStore } from "../brains/sessions.ts";
import type { AgentAssignment, TraceEvent, TraceListener } from "../core/domain.ts";
import { DESK, type InboxDesk } from "../mail/inbox.ts";
import { isAbort } from "../std/aio.ts";
import { errorText } from "../std/errors.ts";
import type { ChatTraceListener } from "./message_routing.ts";
import { policyOf, type Seat } from "./seats.ts";
import type { Turns } from "./turns.ts";

export interface DepartmentAnswerDependencies {
  readonly brain: Brain;
  readonly sessions: SessionStore;
  readonly roster: Pick<Roster, "department">;
  readonly notify: (chat: string, text: string) => Promise<void>;
  readonly turns: Pick<Turns, "failWith">;
  readonly onTrace: ChatTraceListener | null;
}

export interface Question {
  readonly task: AgentAssignment;
  readonly signal: AbortSignal;
}

type Ask = (trace: TraceListener | undefined) => Promise<unknown>;

export class DepartmentAnswers {
  private readonly dependencies: DepartmentAnswerDependencies;

  constructor(dependencies: DepartmentAnswerDependencies) {
    this.dependencies = dependencies;
  }

  async fromDepartment(name: string, seat: Seat | null, { task, signal }: Question): Promise<void> {
    const { brain, sessions, roster, notify } = this.dependencies;
    const custom = roster.department(name);
    if (custom === null) {
      await notify(task.channel, `unknown department ${name}`);
      return;
    }
    const policy = policyOf(seat);
    const askAgent: Ask = (trace: TraceListener | undefined): Promise<unknown> =>
      new DepartmentAgent(brain, sessions, {
        name: custom.name,
        prompt: custom.prompt,
        kit: policy.kit,
        seat,
        confined: policy.confined,
        ...policy.run,
      }).run(task, trace, signal);
    await this.answer(name, { task, signal }, askAgent);
  }

  async fromDesk(desk: InboxDesk, { task, signal }: Question): Promise<void> {
    const { brain, sessions } = this.dependencies;
    const askAgent: Ask = (trace: TraceListener | undefined): Promise<unknown> =>
      new DeskAgent(brain, sessions, {
        name: DESK,
        prompt: desk.persona(),
        functions: desk.tools(),
      }).run(task, trace, signal);
    await this.answer(DESK, { task, signal }, askAgent);
  }

  private async answer(name: string, { task, signal }: Question, askAgent: Ask): Promise<void> {
    const { onTrace, turns } = this.dependencies;
    const chat = task.channel;
    const trace = onTrace ? (event: TraceEvent): void => onTrace(chat, name, event) : undefined;
    try {
      await askAgent(trace);
    } catch (error) {
      if (isAbort(error)) throw error;
      await turns.failWith(signal, chat, `${name} could not answer: ${errorText(error)}`);
    }
  }
}
