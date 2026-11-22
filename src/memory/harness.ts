/**
 * What the harness writes to the memory as a feature goes through its gates: the feature, its
 * plan, what it changed, what a human decided, what the human steered, a skill that was saved,
 * and what a gate does to the facts its run wrote. Plain values only: this part never sees a
 * Feature.
 */
import { splitLines } from "../compat.ts";
import type { Entities } from "./entities.ts";
import type { Facts } from "./facts.ts";
import { type EntityKind, eid, type FactRec, MAX_TEXT, now, PENDING_HEAD, parts } from "./model.ts";
import type { Store } from "./store.ts";

/** A human's call at a gate. */
export interface Decision {
  gate: string;
  task: string | null;
  approved: boolean;
  by: string;
  reason: string;
}

export class HarnessMemory {
  private readonly store: Store;
  private readonly entities: Entities;
  private readonly facts: Facts;

  constructor(store: Store, entities: Entities, facts: Facts) {
    this.store = store;
    this.entities = entities;
    this.facts = facts;
  }

  /** Record a feature; its request is searchable, and is only overwritten by a new one. */
  feature(fid: string, name: string, request = ""): void {
    const title = (splitLines(name.trim())[0] ?? fid).trim().slice(0, 80) || fid;
    const feature = eid("feature", fid);
    this.store.tx(() => {
      this.store.run(
        "INSERT INTO entity(id, kind, name, body) VALUES (?, 'feature', ?, ?) " +
          "ON CONFLICT(id) DO UPDATE SET name = excluded.name, " +
          "body = CASE WHEN excluded.body <> '' THEN excluded.body ELSE body END",
        feature,
        title,
        request,
      );
      this.entities.indexEntity(feature);
    });
  }

  /** The plan's tasks and the files each says it touches (files may not exist yet). */
  planned(fid: string, tasks: readonly (readonly [string, string, readonly string[]])[]): void {
    this.store.tx(() => {
      for (const [tid, role, files] of tasks) {
        const task = eid("task", `${fid}/${tid}`);
        this.store.run(
          "INSERT INTO entity(id, kind, name) VALUES (?, 'task', ?) " +
            "ON CONFLICT(id) DO UPDATE SET name = excluded.name",
          task,
          `${tid} · ${role}`,
        );
        this.entities.indexEntity(task);
        this.entities.link(eid("feature", fid), "plans", task);
        this.entities.files(task, "touches", files);
      }
    });
  }

  /** The files a task wrote. */
  changed(fid: string, task: string, files: readonly string[]): void {
    this.store.tx(() => {
      const entity = eid("task", `${fid}/${task}`);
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
    let text = `${d.gate} gate${d.task ? ` (task ${d.task})` : ""}`;
    text += d.approved ? ": approved" : ": rejected";
    text += why ? `: ${why}` : "";
    this.store.tx(() => {
      const about: [string, EntityKind, string][] = [[eid("feature", fid), "feature", fid]];
      if (d.task) about.push([eid("task", `${fid}/${d.task}`), "task", d.task]);
      for (const f of files) {
        const p = this.entities.tryPath(f);
        if (p !== null) about.push([eid("file", p), "file", p]);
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
          at: now(),
          state: "kept",
          confirmed: true,
        },
        new Map(about.map(([entity]) => [entity, null])),
      );
      if (fact === null) return;
      for (const [entity, kind, name] of about) this.entities.ensure(entity, kind, name);
    });
  }

  /**
   * The human applied a `/steer` proposal: a rule for `path` or a check in it. Why the file
   * changed is worth recalling next to the file; the harness records it, so it is the human's
   * decision and needs no gate.
   */
  steered(kind: string, problem: string, proposal: string, file: string): void {
    const text = `the human chose to add this ${kind}: ${proposal} (problem: ${problem})`;
    const [rel] = this.entities.path(file);
    this.decisionFact(text.slice(0, MAX_TEXT), "decision", "human", eid("file", rel), "file");
  }

  /** A skill was saved after the human confirmed its draft: the skill, and the chat it was learned in, become part of the memory. */
  skillSaved(name: string, description: string, chat: string): void {
    this.decisionFact(
      `skill ${name}: ${description}`.slice(0, MAX_TEXT),
      "reference",
      "developer",
      eid("skill", name),
      "skill",
      chat,
    );
  }

  /** A kept, confirmed fact the human already stood behind, about one entity; a chat it came from becomes that entity's `learned_from`. */
  private decisionFact(
    text: string,
    kind: string,
    role: string,
    entity: string,
    entityKind: EntityKind,
    chat = "",
  ): void {
    this.store.tx(() => {
      this.entities.ensure(entity, entityKind, parts(entity).rest);
      // saved again: the new text replaces what it said before. Looked up before the new fact
      // is written, so the new one is not among them.
      const older =
        entityKind === "skill"
          ? this.store.all<Pick<FactRec, "id">>(
              "SELECT id FROM fact WHERE kind = 'reference' " +
                "AND source = 'decided' AND role = 'developer' AND state = 'kept' " +
                "AND text LIKE ? AND id IN (SELECT fact FROM about WHERE entity = ?)",
              `skill ${parts(entity).rest}: %`,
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
          at: now(),
          state: "kept",
          confirmed: true,
        },
        new Map([[entity, null]]),
      );
      for (const { id } of older) this.facts.retire(id, "skill saved again", fact, false);
      if (chat) {
        this.entities.ensure(eid("chat", chat), "chat", chat);
        this.entities.link(entity, "learned_from", eid("chat", chat));
      }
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
      this.store.run(
        "UPDATE fact SET retiring = NULL WHERE json_extract(retiring, '$.feature') = ?",
        fid,
      );
      this.store.run(
        "DELETE FROM edge WHERE src = ? OR src LIKE ?",
        eid("feature", fid),
        eid("task", `${fid}/%`),
      );
      for (const { id } of this.store.all<{ id: string }>(
        "SELECT id FROM entity WHERE id LIKE ?",
        eid("task", `${fid}/%`),
      )) {
        this.entities.drop(id);
      }
    });
  }

  /** What a gate slip shows besides the work: the facts this feature's task wrote and the retirements it asked for, which Approve keeps and Reject drops. */
  pendingText(fid: string, task: string | null): string {
    const lines: string[] = [];
    for (const f of this.store.all<Pick<FactRec, "id" | "text" | "kind" | "source">>(
      "SELECT id, text, kind, source FROM fact WHERE state = 'pending' AND feature = ? " +
        "AND (task IS ? OR task IS NULL) ORDER BY id",
      fid,
      task,
    )) {
      const names = this.entities.names(f.id).join(", ");
      lines.push(`+ #${f.id} ${f.kind}: ${f.text} (about ${names}; ${f.source})`);
    }
    for (const { fact, text, ask } of this.facts.asks(fid, task)) {
      lines.push(`- #${fact} "${text}": ${ask.why}`);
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
      for (const { id } of this.store.all<Pick<FactRec, "id">>(
        "SELECT id FROM fact WHERE state = 'pending' AND feature = ? " +
          "AND (task IS ? OR task IS NULL)",
        fid,
        task,
      )) {
        if (approved) {
          this.store.run(
            "UPDATE fact SET state = 'kept', confirmed = confirmed OR ? WHERE id = ?",
            human ? 1 : 0,
            id,
          );
        } else {
          this.facts.erase(id);
        }
      }
      for (const { fact, ask } of this.facts.asks(fid, task)) {
        if (approved && human) {
          this.facts.retire(fact, ask.why, ask.replaced_by, true);
        } else if (approved) {
          ask.feature = "";
          this.store.run("UPDATE fact SET retiring = ? WHERE id = ?", JSON.stringify(ask), fact);
        } else {
          this.store.run("UPDATE fact SET retiring = NULL WHERE id = ?", fact);
        }
      }
    });
  }
}
