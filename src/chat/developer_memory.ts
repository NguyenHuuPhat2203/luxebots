import type { AgentAssignment, HarnessTool, Toolkit } from "../core/domain.ts";
import type { NotesJournal } from "../core/notes_journal.ts";
import type { UiLog } from "../core/uilog.ts";
import { Caller, type Memory } from "../memory/index.ts";
import { memoryTools } from "../memory/tools.ts";
import { errorText } from "../std/errors.ts";
import type { Approvals } from "./approvals.ts";
import { searchChatsTool } from "./chat_search.ts";
import { policyOf, type Seat } from "./seats.ts";

const JOURNAL_TITLE_SHOWN_CHARS: number = 40;

export interface DeveloperMemoryDependencies {
  readonly memory: Pick<Memory, "agents" | "harness"> | null;
  readonly chats: Pick<UiLog, "find" | "title"> | null;
  readonly journal: Pick<NotesJournal, "sync"> | null;
  readonly approvals: Pick<Approvals, "readWeb">;
  readonly said: ((chat: string) => string) | null;
  readonly notify: (chat: string, text: string) => Promise<void>;
}

export interface Recalled {
  readonly functions: readonly HarnessTool[];
  readonly task: AgentAssignment;
}

export class DeveloperMemory {
  private readonly dependencies: DeveloperMemoryDependencies;

  constructor(dependencies: DeveloperMemoryDependencies) {
    this.dependencies = dependencies;
  }

  recall(task: AgentAssignment, kit: Toolkit | null, seat: Seat | null): Recalled {
    const { memory, chats, approvals, said, notify } = this.dependencies;
    const policy = policyOf(seat);
    const chat = task.channel;
    const search =
      policy.owns && chats ? [searchChatsTool(chats, chat, () => approvals.readWeb(chat))] : [];
    if (!memory || policy.memory === "none") return { functions: search, task };
    const words = task.instruction;
    const caller = new Caller("developer", {
      chat,
      humanWords: (): string => (said ? said(chat) : words),
    });
    const canWrite = policy.memory === "write" && !(kit?.lendsNoWriters ?? false);
    const functions = [
      ...memoryTools(memory.agents, caller, {
        canWrite,
        told: (line: string) => notify(chat, line),
      }),
      ...search,
    ];
    const brief = memory.agents.briefRequest(caller, words);
    return {
      functions,
      task: brief ? { ...task, instruction: `${words}\n\n${brief}` } : task,
    };
  }

  async journalNotes(chat: string, seat: Seat | null): Promise<void> {
    const { chats, journal, notify } = this.dependencies;
    if (journal === null || !policyOf(seat).owns) return;
    try {
      const title = chats?.title(chat).slice(0, JOURNAL_TITLE_SHOWN_CHARS);
      journal.sync(`developer · chat ${title || chat || "web"}`);
    } catch (error) {
      await notify(chat, `notes journal: ${errorText(error)}`);
    }
  }
}
