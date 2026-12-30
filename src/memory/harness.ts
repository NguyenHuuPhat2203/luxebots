/**
 * What the harness writes to the memory as a feature goes through its gates: the feature, its
 * plan, what it changed, what a human decided (at a gate, or on a chat's change), what the
 * human steered, a skill that was saved, and what a gate does to the facts its run wrote and
 * to the facts its briefs held (`settle`, `chatAnswered`). Plain values only: this part never
 * sees a Feature.
 */
import type { Entities } from "./entities.ts";
import type { Facts } from "./facts.ts";
import type { MemoryStore } from "./memory_store.ts";
import {
  type EntityKind,
  entityId,
  type FactRec,
  type Kind,
  MAX_TEXT,
  PENDING_HEAD,
  splitId,
  type Verdict,
} from "./model.ts";

/** A human's call at a gate. */
export interface Decision {
  gate: string;
  task: string | null;
  approved: boolean;
  by: string;
  reason: string;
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

  /** Record a feature; its request is searchable, and is only overwritten by a new one. */
  feature(fid: string, name: string, request = ""): void {
    const feature = entityId("feature", fid);
    this.store.tx(() => {
      this.store.run(
        "INSERT INTO entity(id, kind, name, body) VALUES (?, 'feature', ?, ?) " +
          "ON CONFLICT(id) DO UPDATE SET name = excluded.name, " +
          "body = CASE WHEN excluded.body <> '' THEN excluded.body ELSE body END",
        feature,
        name,
        request,
      );
      this.entities.indexEntity(feature);
    });
  }

  /** The plan's tasks and the files each says it touches (files may not exist yet). */
  planned(fid: string, tasks: readonly (readonly [string, string, readonly string[]])[]): void {
    this.store.tx(() => {
      for (const [tid, role, files] of tasks) {
        const task = entityId("task", `${fid}/${tid}`);
        this.store.run(
          "INSERT INTO entity(id, kind, name) VALUES (?, 'task', ?) " +
            "ON CONFLICT(id) DO UPDATE SET name = excluded.name",
          task,
          `${tid} · ${role}`,
        );
        this.entities.indexEntity(task);
        this.entities.link(entityId("feature", fid), "plans", task);
        this.entities.files(task, "touches", files);
      }
    });
  }

  /** The files a task wrote. */
  changed(fid: string, task: string, files: readonly string[]): void {
    this.store.tx(() => {
      const entity = entityId("task", `${fid}/${task}`);
      this.entities.ensure(entity, "task", task);
      this.entities.files(entity, "changed", files);
    });
  }

  /**
   * A human's call at a gate that says something: a rejection, or an approval with a reason.
   * Bare approvals and automatic passes are not worth remembering. `n` numbers the feature's
   * decisions, so the same one is never written twice.
   */
  decided(fid: string, n: number, d: Decision, files: readonly string[]): void {
    const why = d.reason.trim();
    if (d.by !== "human" || (d.approved && why === "")) return;
    const verdict: Verdict = d.approved ? "approved" : "rejected";
    let text = `${d.gate} gate${d.task ? ` (task ${d.task})` : ""}`;
    text += `: ${verdict}`;
    text += why ? `: ${why}` : "";
    this.store.tx(() => {
      const about: [string, EntityKind, string][] = [[entityId("feature", fid), "feature", fid]];
      if (d.task) about.push([entityId("task", `${fid}/${d.task}`), "task", d.task]);
      for (const f of files) {
        const p = this.entities.tryPath(f);
        if (p !== null) about.push([entityId("file", p), "file", p]);
      }
      const fact = this.facts.add(
        {
          key: `decision:${fid}:${n}`,
          text,
          kind: "decision",
          source: "decided",
          role: "human",
          feature: fid,
          task: d.task,
          at: this.store.now(),
          state: "kept",
          verdict,
          confirmed: true,
        },
        new Map(about.map(([entity]) => [entity, null])),
      );
      if (fact === null) return;
      for (const [entity, kind, name] of about) this.entities.ensure(entity, kind, name);
    });
  }

  /**
   * A human answered a chat's change. A reason worth keeping (a bare approval or a bare Reject
   * says nothing) becomes a kept, confirmed `decided` fact about the files of the change, so
   * the next agent that edits one of them is handed it; `change` numbers the chat's changes,
   * so the same one is never written twice. Either way the answer counts for the facts the
   * chat was briefed with since the last one (`Facts.answered`).
   */
  chatAnswered(
    chat: string,
    change: number,
    approved: boolean,
    reason: string,
    files: readonly string[],
  ): void {
    const why = reason.trim();
    this.store.tx(() => {
      this.facts.answered(entityId("chat", chat), approved);
      if (why === "") return;
      const about = new Map<string, number | null>();
      for (const f of files) {
        const p = this.entities.tryPath(f);
        if (p === null) continue;
        this.entities.ensure(entityId("file", p), "file", p);
        about.set(entityId("file", p), null);
      }
      if (about.size === 0) return; // a decision about nothing could not be found again
      const verdict: Verdict = approved ? "approved" : "rejected";
      this.facts.add(
        {
          key: `chat-decision:${change}`,
          text: `chat change #${change}: ${verdict}: ${why}`.slice(0, MAX_TEXT),
          kind: "decision",
          source: "decided",
          role: "human",
          chat,
          at: this.store.now(),
          state: "kept",
          verdict,
          confirmed: true,
        },
        about,
      );
    });
  }

  /**
   * The human applied a `/retro` proposal: a rule for `path` or a check in it. Why the file
   * changed is worth recalling next to the file; the harness records it, so it is the human's
   * decision and needs no gate.
   */
  steered(kind: string, problem: string, proposal: string, file: string): number {
    const text = `the human chose to add this ${kind}: ${proposal} (problem: ${problem})`;
    const [rel] = this.entities.path(file);
    return this.decisionFact(
      text.slice(0, MAX_TEXT),
      "decision",
      "human",
      entityId("file", rel),
      "file",
    );
  }

  /**
   * A `/retro` check is in the repo: the decisions it came from (`keys`, as `decided` and
   * `chatAnswered` keyed them) need no place in a brief any more. The kept ones among them are
   * retired with `why`, replaced by `by` (the fact `steered` wrote); the rows stay as history.
   * Returns how many were retired.
   */
  enforced(keys: readonly string[], why: string, by: number | null): number {
    return this.store.tx(() => {
      let retired = 0;
      for (const key of keys) {
        const row = this.store.get<Pick<FactRec, "id">>(
          "SELECT id FROM fact WHERE key = ? AND state = 'kept'",
          key,
        );
        if (row === undefined) continue;
        this.facts.retire(row.id, why, by);
        retired += 1;
      }
      return retired;
    });
  }

  /** A skill was saved after the human confirmed its draft: the skill, and the chat it was learned in, become part of the memory. */
  skillSaved(name: string, description: string, chat: string): void {
    this.decisionFact(
      `skill ${name}: ${description}`.slice(0, MAX_TEXT),
      "reference",
      "developer",
      entityId("skill", name),
      "skill",
      chat,
    );
  }

  /** A kept, confirmed fact the human already stood behind, about one entity; a chat it came from becomes that entity's `learned_from`. */
  private decisionFact(
    text: string,
    kind: Kind,
    role: string,
    entity: string,
    entityKind: EntityKind,
    chat = "",
  ): number {
    return this.store.tx(() => {
      this.entities.ensure(entity, entityKind, splitId(entity).rest);
      // saved again: the new text replaces what it said before. Looked up before the new fact
      // is written, so the new one is not among them.
      const older =
        entityKind === "skill"
          ? this.store.all<Pick<FactRec, "id">>(
              "SELECT id FROM fact WHERE kind = 'reference' " +
                "AND source = 'decided' AND role = 'developer' AND state = 'kept' " +
                "AND text LIKE ? AND id IN (SELECT fact FROM about WHERE entity = ?)",
              `skill ${splitId(entity).rest}: %`,
              entity,
            )
          : [];
      const fact = this.facts.add(
        {
          text,
          kind,
          source: "decided",
          role,
          chat,
          at: this.store.now(),
          state: "kept",
          confirmed: true,
        },
        new Map([[entity, null]]),
      );
      for (const { id } of older) this.facts.retire(id, "skill saved again", fact);
      if (chat) {
        this.entities.ensure(entityId("chat", chat), "chat", chat);
        this.entities.link(entity, "learned_from", entityId("chat", chat));
      }
      return fact;
    });
  }

  /** Forget what a discarded feature left: its decisions, its unapproved facts, the retirements it asked for, and its tasks. */
  dropFeature(fid: string): void {
    this.store.tx(() => {
      const gone = this.store.all<Pick<FactRec, "id">>(
        "SELECT id FROM fact WHERE key LIKE ? OR (state = 'pending' AND feature = ?)",
        `decision:${fid}:%`,
        fid,
      );
      for (const { id } of gone) this.facts.erase(id);
      this.facts.clearRequests(fid);
      this.store.run(
        "DELETE FROM edge WHERE src = ? OR src LIKE ?",
        entityId("feature", fid),
        entityId("task", `${fid}/%`),
      );
      for (const { id } of this.store.all<{ id: string }>(
        "SELECT id FROM entity WHERE id LIKE ?",
        entityId("task", `${fid}/%`),
      )) {
        this.entities.drop(id);
      }
    });
  }

  /** What a gate slip shows besides the work: the facts this feature's task wrote and the retirements it asked for, which Approve keeps and Reject drops. */
  pendingText(fid: string, task: string | null): string {
    const lines: string[] = [];
    for (const f of this.facts.pending(fid, task)) {
      const names = this.entities.names(f.id).join(", ");
      lines.push(`+ #${f.id} ${f.kind}: ${f.text} (about ${names}; ${f.source})`);
    }
    for (const { fact, text, request } of this.facts.retireRequests(fid, task)) {
      lines.push(`- #${fact} "${text}": ${request.why}`);
    }
    return lines.length > 0 ? `${PENDING_HEAD}\n${lines.join("\n")}` : "";
  }

  /**
   * A gate was answered: Approve keeps the task's pending facts (a human's word also confirms
   * them), Reject drops them. A retirement is carried out only on a human's approval; a gate
   * that passed on its own leaves it waiting for a human.
   */
  settle(fid: string, task: string | null, answer: { approved: boolean; human: boolean }): void {
    const { approved, human } = answer;
    this.store.tx(() => {
      this.facts.answered(
        task ? entityId("task", `${fid}/${task}`) : entityId("feature", fid),
        approved,
      );
      if (approved) this.facts.keepPending(fid, task, { confirmed: human });
      else this.facts.dropPending(fid, task);
      for (const waiting of this.facts.retireRequests(fid, task)) {
        if (approved && human) {
          this.facts.retireByHuman(waiting.fact, waiting.request.why, waiting.request.replacedBy);
        } else if (approved) {
          this.facts.releaseRequest(waiting);
        } else {
          this.facts.keep(waiting.fact);
        }
      }
    });
  }
}
