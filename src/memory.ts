/**
 * The project's memory as a typed graph in SQLite: entities (features, their tasks, files,
 * topics, skills, the notes of the auto memory), the facts the team learned about them and how
 * they link; what each agent is shown before it starts. An agent never deletes a kept fact: one
 * that stops being true is retired with why and what replaced it, so the history stays (only a
 * human deletes it); an agent's own fact that was never approved is dropped. The tools agents
 * remember and recall with are in `memory_tools.ts`, the Obsidian vault in `memory_export.ts`.
 *
 * `Graph` is the one place that wires the parts in `memory/` over one SQLite file; each caller
 * takes the part it needs: `harness` (what the gates write), `agents` (recall, remember, forget,
 * the brief), `human` (what the human sees and changes), `cleanup` (lint, propose, apply).
 */
import { AgentMemory } from "./memory/agent.ts";
import { MemoryCleanUp } from "./memory/cleanup.ts";
import { Entities } from "./memory/entities.ts";
import { Facts } from "./memory/facts.ts";
import { HarnessMemory } from "./memory/harness.ts";
import { HumanMemory } from "./memory/human.ts";
import { Notes } from "./memory/notes.ts";
import { Store } from "./memory/store.ts";

export type { AgentMemory } from "./memory/agent.ts";
export type { MemoryCleanUp } from "./memory/cleanup.ts";
export type { HarnessMemory } from "./memory/harness.ts";
export type { HumanMemory, VaultEntity } from "./memory/human.ts";
export {
  BRIEF_HEAD,
  day,
  KINDS,
  MAX_ABOUT,
  NOTHING,
  norm,
  type Outcome,
  PENDING_HEAD,
  parts,
  SOURCES,
  Who,
} from "./memory/model.ts";

export class Memory {
  /** The file is new, so the event log may be replayed into it once (later, what the human deleted must stay deleted). */
  readonly fresh: boolean;
  readonly harness: HarnessMemory;
  readonly agents: AgentMemory;
  readonly human: HumanMemory;
  readonly cleanup: MemoryCleanUp;

  /**
   * `repo` null: a company server, the repo is not on this disk (no file checks, no hashes);
   * `notes`: the auto memory's folder, read as `note` entities.
   */
  constructor(file: string, repo: string | null, notes: string | null = null) {
    const store = new Store(file);
    const entities = new Entities(store, repo);
    const folder = new Notes(store, entities, notes);
    const facts = new Facts(store, entities);
    this.fresh = store.fresh;
    this.harness = new HarnessMemory(store, entities, facts);
    this.agents = new AgentMemory(store, entities, folder, facts);
    this.human = new HumanMemory(store, entities, folder, facts);
    this.cleanup = new MemoryCleanUp(store, entities, folder, facts);
  }
}
