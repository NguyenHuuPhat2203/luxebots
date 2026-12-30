/**
 * The project's memory as a typed graph in SQLite: entities (features, their tasks, files,
 * topics, skills, the notes of the auto memory), the facts the team learned about them and how
 * they link; what each agent is shown before it starts. An agent never deletes a kept fact: one
 * that stops being true is retired with why and what replaced it, so the history stays (only a
 * human deletes it); an agent's own fact that was never approved is dropped. The tools agents
 * remember and recall with are in `memory/tools.ts`, the Obsidian vault in `memory/export.ts`.
 *
 * `Memory` is the one place that wires the parts in `memory/` over one SQLite file; each caller
 * takes the part it needs: `harness` (what the gates write), `agents` (recall, remember, forget,
 * the brief), `human` (what the human sees and changes), `cleanup` (lint, propose, apply).
 */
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
  FACT_SOURCES,
  isoDay,
  KINDS,
  MAX_ABOUT,
  NOTHING_RECALLED,
  normalizeName,
  PENDING_HEAD,
  splitId,
  type WriteOutcome,
} from "./model.ts";

/** What `Memory` takes besides its places. */
interface MemoryOptions {
  now?: () => number;
  secrets?: () => Readonly<Record<string, string>>;
}

export class Memory {
  /** The file is new, so the event log may be replayed into it once (later, what the human deleted must stay deleted). */
  readonly fresh: boolean;
  readonly harness: HarnessMemory;
  readonly agents: AgentMemory;
  readonly human: HumanMemory;
  readonly cleanup: MemoryCleanUp;

  /**
   * `repo` null: a company server, the repo is not on this disk (no file checks, no hashes);
   * `notes`: the auto memory's folder, read as `note` entities; `now`: the clock in unix
   * seconds (default: the real one); `secrets`: the store's secrets as of now (name -> value),
   * which `remember` refuses to write (default: none; a credential's shape is refused anyway).
   */
  constructor(
    file: string,
    repo: string | null,
    notes: string | null = null,
    { now, secrets = () => ({}) }: MemoryOptions = {},
  ) {
    const store = new MemoryStore(file, now);
    const entities = new Entities(store, repo);
    const folder = new Notes(store, entities, notes);
    const facts = new Facts(store, entities);
    this.fresh = store.fresh;
    this.harness = new HarnessMemory(store, entities, facts);
    this.agents = new AgentMemory(store, entities, folder, facts, secrets);
    this.human = new HumanMemory(store, entities, folder, facts);
    this.cleanup = new MemoryCleanUp(store, entities, folder, facts);
  }
}
