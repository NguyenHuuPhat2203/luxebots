import type { Entities } from "./entities.ts";
import type { Facts } from "./facts.ts";
import type { MemoryStore } from "./memory_store.ts";
import {
  type EntityKind,
  entityId,
  type FactKind,
  gateDecisionText,
  MAX_TEXT,
  PENDING_HEAD,
  splitId,
  type Verdict,
} from "./model.ts";
import { numberAt, textAt } from "./rows.ts";

export interface Decision {
  gate: string;
  task: string | null;
  approved: boolean;
  decidedBy: string;
  reason: string;
}

export interface PlannedTask {
  readonly id: string;
  readonly role: string;
  readonly files: readonly string[];
}

export interface ChatAnswer {
  readonly chat: string;
  readonly change: number;
  readonly verdict: Verdict;
  readonly reason: string;
  readonly files: readonly string[];
}

interface AboutEntity {
  readonly entity: string;
  readonly kind: EntityKind;
  readonly name: string;
}

interface StoodBehindFact {
  readonly text: string;
  readonly kind: FactKind;
  readonly role: string;
  readonly entity: string;
  readonly entityKind: EntityKind;
  readonly chat?: string;
}

export class HarnessMemory {
  private readonly store: MemoryStore;
  private readonly entities: Entities;
  private readonly facts: Facts;

  constructor(store: MemoryStore, entities: Entities, facts: Facts) {
    this.store = store;
    this.entities = entities;
    this.facts = facts;
  }

  recordFeature(featureId: string, name: string, request: string = ""): void {
    const feature: string = entityId("feature", featureId);
    this.store.transaction(() => {
      this.store.run(
        "INSERT INTO entity(id, kind, name, body) VALUES (?, 'feature', ?, ?) " +
          "ON CONFLICT(id) DO UPDATE SET name = excluded.name, " +
          "body = CASE WHEN excluded.body <> '' THEN excluded.body ELSE body END",
        feature,
        this.facts.withoutSecrets(name),
        this.facts.withoutSecrets(request),
      );
      this.entities.search.indexEntity(feature);
    });
  }

  recordPlan(featureId: string, tasks: readonly PlannedTask[]): void {
    this.store.transaction(() => {
      for (const { id: taskId, role, files } of tasks) {
        const task: string = entityId("task", `${featureId}/${taskId}`);
        this.store.run(
          "INSERT INTO entity(id, kind, name) VALUES (?, 'task', ?) " +
            "ON CONFLICT(id) DO UPDATE SET name = excluded.name",
          task,
          `${taskId} · ${role}`,
        );
        this.entities.search.indexEntity(task);
        this.entities.link(entityId("feature", featureId), "plans", task);
        this.entities.linkFiles(task, "touches", files);
      }
    });
  }

  recordChangedFiles(featureId: string, task: string, files: readonly string[]): void {
    this.store.transaction(() => {
      const entity: string = entityId("task", `${featureId}/${task}`);
      this.entities.ensure(entity, "task", task);
      this.entities.linkFiles(entity, "changed", files);
    });
  }

  recordDecision(
    featureId: string,
    decisionNumber: number,
    decision: Decision,
    files: readonly string[],
  ): void {
    const why: string = decision.reason.trim();
    if (decision.decidedBy !== "human" || (decision.approved && why === "")) return;
    const { gate, task } = decision;
    const verdict: Verdict = decision.approved ? "approved" : "rejected";
    this.store.transaction(() => {
      const about: AboutEntity[] = this.decisionSubjects(featureId, task, files);
      for (const { entity, kind, name } of about) this.entities.ensure(entity, kind, name);
      this.facts.add(
        {
          key: `decision:${featureId}:${decisionNumber}`,
          text: gateDecisionText({ gate, task, verdict, why }),
          kind: "decision",
          source: "decided",
          role: "human",
          feature: featureId,
          task,
          writtenAt: this.store.now(),
          state: "kept",
          verdict,
          confirmed: true,
        },
        new Map(about.map(({ entity }) => [entity, null])),
      );
    });
  }

  private decisionSubjects(
    featureId: string,
    task: string | null,
    files: readonly string[],
  ): AboutEntity[] {
    const about: AboutEntity[] = [
      { entity: entityId("feature", featureId), kind: "feature", name: featureId },
    ];
    if (task) {
      about.push({ entity: entityId("task", `${featureId}/${task}`), kind: "task", name: task });
    }
    for (const file of files) {
      const relative: string | null = this.entities.tryRepoPath(file);
      if (relative !== null) {
        about.push({ entity: entityId("file", relative), kind: "file", name: relative });
      }
    }
    return about;
  }

  chatAnswered({ chat, change, verdict, reason, files }: ChatAnswer): void {
    const why: string = reason.trim();
    this.store.transaction(() => {
      this.facts.countAnswer(entityId("chat", chat), verdict);
      if (why === "") return;
      const about: Map<string, null> = this.changedFiles(files);
      const canBeRecalled: boolean = about.size > 0;
      if (!canBeRecalled) return;
      this.facts.add(
        {
          key: `chat-decision:${change}`,
          text: `chat change #${change}: ${verdict}: ${why}`.slice(0, MAX_TEXT),
          kind: "decision",
          source: "decided",
          role: "human",
          chat,
          writtenAt: this.store.now(),
          state: "kept",
          verdict,
          confirmed: true,
        },
        about,
      );
    });
  }

  private changedFiles(files: readonly string[]): Map<string, null> {
    const about: Map<string, null> = new Map();
    for (const file of files) {
      const relative: string | null = this.entities.tryRepoPath(file);
      if (relative === null) continue;
      this.entities.ensure(entityId("file", relative), "file", relative);
      about.set(entityId("file", relative), null);
    }
    return about;
  }

  recordRetroChoice(kind: string, problem: string, proposal: string, file: string): number {
    const text: string = `the human chose to add this ${kind}: ${proposal} (problem: ${problem})`;
    return this.addStoodBehind({
      text: text.slice(0, MAX_TEXT),
      kind: "decision",
      role: "human",
      entity: entityId("file", this.entities.repoPath(file).path),
      entityKind: "file",
    });
  }

  enforced(keys: readonly string[], why: string, replacedBy: number | null): number {
    return this.store.transaction(() => {
      let retired: number = 0;
      for (const key of keys) {
        const row = this.store.get("SELECT id FROM fact WHERE key = ? AND state = 'kept'", key);
        if (row === undefined) continue;
        this.facts.retire({ fact: numberAt(row, "id"), why, replacedBy });
        retired += 1;
      }
      return retired;
    });
  }

  skillSaved(name: string, description: string, chat: string): void {
    this.addStoodBehind({
      text: `skill ${name}: ${description}`.slice(0, MAX_TEXT),
      kind: "reference",
      role: "developer",
      entity: entityId("skill", name),
      entityKind: "skill",
      chat,
    });
  }

  private addStoodBehind(stated: StoodBehindFact): number {
    const { text, kind, role, entity, entityKind, chat = "" } = stated;
    return this.store.transaction(() => {
      this.entities.ensure(entity, entityKind, splitId(entity).rest);
      const older: number[] = entityKind === "skill" ? this.earlierSkillFacts(entity) : [];
      const fact: number = this.facts.add(
        {
          text,
          kind,
          source: "decided",
          role,
          chat,
          writtenAt: this.store.now(),
          state: "kept",
          confirmed: true,
        },
        new Map([[entity, null]]),
      );
      for (const id of older) {
        this.facts.retire({ fact: id, why: "skill saved again", replacedBy: fact });
      }
      if (chat) {
        this.entities.ensure(entityId("chat", chat), "chat", chat);
        this.entities.link(entity, "learned_from", entityId("chat", chat));
      }
      return fact;
    });
  }

  private earlierSkillFacts(entity: string): number[] {
    return this.store
      .all(
        "SELECT id FROM fact WHERE kind = 'reference' " +
          "AND source = 'decided' AND role = 'developer' AND state = 'kept' " +
          "AND text LIKE ? AND id IN (SELECT fact FROM about WHERE entity = ?)",
        `skill ${splitId(entity).rest}: %`,
        entity,
      )
      .map((row) => numberAt(row, "id"));
  }

  dropFeature(featureId: string): void {
    const tasks: string = entityId("task", `${featureId}/%`);
    this.store.transaction(() => {
      const gone = this.store.all(
        "SELECT id FROM fact WHERE key LIKE ? OR (state = 'pending' AND feature = ?)",
        `decision:${featureId}:%`,
        featureId,
      );
      for (const row of gone) this.facts.erase(numberAt(row, "id"));
      this.facts.clearRequests(featureId);
      this.store.run(
        "DELETE FROM edge WHERE src = ? OR src LIKE ?",
        entityId("feature", featureId),
        tasks,
      );
      for (const row of this.store.all("SELECT id FROM entity WHERE id LIKE ?", tasks)) {
        this.entities.drop(textAt(row, "id"));
      }
    });
  }

  pendingText(featureId: string, task: string | null): string {
    const lines: string[] = [];
    for (const fact of this.facts.pending(featureId, task)) {
      const names: string = this.entities.labelsOf(fact.id).join(", ");
      lines.push(`+ #${fact.id} ${fact.kind}: ${fact.text} (about ${names}; ${fact.source})`);
    }
    for (const { fact, text, request } of this.facts.retireRequests(featureId, task)) {
      lines.push(`- #${fact} "${text}": ${request.why}`);
    }
    return lines.length > 0 ? `${PENDING_HEAD}\n${lines.join("\n")}` : "";
  }

  settle(
    featureId: string,
    task: string | null,
    answer: { approved: boolean; human: boolean },
  ): void {
    const { approved, human } = answer;
    this.store.transaction(() => {
      this.facts.countAnswer(
        task ? entityId("task", `${featureId}/${task}`) : entityId("feature", featureId),
        approved ? "approved" : "rejected",
      );
      if (approved) this.facts.keepPending(featureId, task, { confirmed: human });
      else this.facts.dropPending(featureId, task);
      for (const waiting of this.facts.retireRequests(featureId, task)) {
        const { why, replacedBy } = waiting.request;
        if (approved && human) {
          this.facts.retireByHuman({ fact: waiting.fact, why, replacedBy });
        } else if (approved) {
          this.facts.releaseRequest(waiting);
        } else {
          this.facts.declineRetirement(waiting.fact);
        }
      }
    });
  }
}
