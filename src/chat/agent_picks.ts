import type { SingleAgent } from "../core/wire.ts";
import { readJson, writeJson } from "../std/files.ts";

export class AgentPicks {
  private readonly file: string;
  private readonly picks: Map<string, SingleAgent>;

  constructor(file: string) {
    this.file = file;
    this.picks = new Map(Object.entries(readJson<Record<string, SingleAgent>>(file, {})));
  }

  agentOf(chat: string): SingleAgent | null {
    return this.picks.get(chat) ?? null;
  }

  keep(chat: string, agent: SingleAgent): void {
    if (this.picks.has(chat)) return;
    this.picks.set(chat, agent);
    this.save();
  }

  drop(chat: string): void {
    if (this.picks.delete(chat)) this.save();
  }

  private save(): void {
    writeJson(this.file, Object.fromEntries(this.picks));
  }
}
