import { AgentMemory } from "./agent.ts";
import { MemoryCleanUp } from "./cleanup.ts";
import { Entities } from "./entities.ts";
import { Facts } from "./facts.ts";
import { HarnessMemory } from "./harness.ts";
import { HumanMemory } from "./human.ts";
import { MemoryStore } from "./memory_store.ts";
import { Notes } from "./notes.ts";

export type { AgentMemory } from "./agent.ts";
export type { MemoryCleanUp } from "./cleanup.ts";
export type { HarnessMemory } from "./harness.ts";
export type { HumanMemory, VaultEntity } from "./human.ts";
export {
  BRIEF_HEAD,
  Caller,
  FACT_KINDS,
  FACT_SOURCES,
  isoDay,
  MAX_ABOUT,
  NOTHING_RECALLED,
  normalizeName,
  PENDING_HEAD,
  splitId,
  type WriteOutcome,
} from "./model.ts";

interface MemoryOptions {
  now?: () => number;
  secrets?: () => Readonly<Record<string, string>>;
}

export class Memory {
  readonly fresh: boolean;
  readonly harness: HarnessMemory;
  readonly agents: AgentMemory;
  readonly human: HumanMemory;
  readonly cleanup: MemoryCleanUp;

  constructor(
    file: string,
    repo: string | null,
    notes: string | null = null,
    { now, secrets = (): Record<string, string> => ({}) }: MemoryOptions = {},
  ) {
    const store: MemoryStore = new MemoryStore(file, now);
    const entities: Entities = new Entities(store, repo);
    const folder: Notes = new Notes(store, entities, notes);
    const facts: Facts = new Facts(store, entities, secrets);
    this.fresh = store.isNewFile;
    this.harness = new HarnessMemory(store, entities, facts);
    this.agents = new AgentMemory(store, entities, folder, facts, secrets);
    this.human = new HumanMemory(store, entities, folder, facts);
    this.cleanup = new MemoryCleanUp(store, entities, folder, facts);
  }
}
