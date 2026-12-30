import type { TurnEnding } from "../core/wire.ts";
import { apartNote, type Conductor, chatHolder } from "../orchestrator/conductor.ts";
import type { Canvas } from "./canvas.ts";
import type { Changes } from "./changes.ts";
import type { GuardedData } from "./data_guard.ts";
import type { DeveloperMemory } from "./developer_memory.ts";
import type { Seat } from "./seats.ts";

export interface TurnAftermathDependencies {
  readonly changes: Pick<Changes, "turnEnded" | "files"> | null;
  readonly canvas: Pick<Canvas, "collect"> | null;
  readonly conductor: Pick<Conductor, "wake" | "shared" | "elsewhere">;
  readonly memory: Pick<DeveloperMemory, "journalNotes">;
  readonly notify: (chat: string, text: string) => Promise<void>;
}

export interface FinishedTurn {
  readonly chat: string;
  readonly cwd: string;
  readonly seat: Seat | null;
  readonly ended: TurnEnding;
  readonly data: Pick<GuardedData, "end"> | null;
}

export class TurnAftermath {
  private readonly dependencies: TurnAftermathDependencies;
  private readonly lastOverlapNotes = new Map<string, string[]>();

  constructor(dependencies: TurnAftermathDependencies) {
    this.dependencies = dependencies;
  }

  async settle({ chat, cwd, seat, ended, data }: FinishedTurn): Promise<void> {
    const { changes, canvas, conductor, memory } = this.dependencies;
    await data?.end();
    if (changes) await canvas?.collect(chat, cwd, changes.files(chat));
    const stillOpen: readonly string[] = (await changes?.turnEnded(chat, ended)) ?? [];
    await memory.journalNotes(chat, seat);
    conductor.wake();
    await this.reportOverlaps(chat, cwd, stillOpen);
  }

  private async reportOverlaps(chat: string, cwd: string, files: readonly string[]): Promise<void> {
    const { conductor, notify } = this.dependencies;
    const holder = chatHolder(chat);
    const shared = conductor.shared(holder);
    const apart = conductor.elsewhere(holder, files, cwd);
    const notes: string[] = [];
    if (shared.length > 0) {
      notes.push(
        `a shell command changed files another job holds: ${shared.join(", ")}; a Reject of either change puts them back`,
      );
    }
    if (apart.length > 0) notes.push(apartNote(apart));
    const alreadySaid = this.lastOverlapNotes.get(chat) ?? [];
    for (const note of notes) if (!alreadySaid.includes(note)) await notify(chat, note);
    if (notes.length > 0) this.lastOverlapNotes.set(chat, notes);
    else this.lastOverlapNotes.delete(chat);
  }
}
