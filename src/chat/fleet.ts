import type { BrainRequest, TraceEvent, TraceListener } from "../core/domain.ts";

export type SubagentStanding = "running" | "done" | "failed" | "stopped";

export interface SubagentView {
  readonly id: string;
  readonly description: string;
  readonly standing: SubagentStanding;
}

export interface TaskLine {
  readonly kind: string;
  readonly text: string;
  readonly input?: unknown;
}

export type Stopped = "stopped" | "idle" | "unknown" | "over";

interface SubagentRecord {
  description: string;
  ended?: SubagentStanding;
}

type RunControl = NonNullable<Parameters<NonNullable<BrainRequest["onControl"]>>[0]>;

interface TaskInput {
  readonly taskId?: unknown;
  readonly taskType?: unknown;
  readonly status?: unknown;
}

const SUBAGENT_TASK_TYPE: string = "local_agent";

const ENDED_BY_STATUS: Readonly<Record<string, SubagentStanding>> = {
  completed: "done",
  failed: "failed",
  killed: "stopped",
  stopped: "stopped",
};

const isTaskInput = (input: unknown): input is TaskInput =>
  typeof input === "object" && input !== null;

function record(records: Map<string, SubagentRecord>, line: TaskLine): void {
  if (line.kind !== "task" || !isTaskInput(line.input)) return;
  const { taskId, taskType, status } = line.input;
  if (typeof taskId !== "string" || (taskType !== undefined && taskType !== SUBAGENT_TASK_TYPE)) {
    return;
  }
  const entry = records.get(taskId) ?? { description: line.text };
  entry.ended = ENDED_BY_STATUS[typeof status === "string" ? status : "running"];
  records.set(taskId, entry);
}

export class Fleet {
  private readonly history: (channel: string) => readonly TaskLine[];
  private readonly records = new Map<string, Map<string, SubagentRecord>>();
  private readonly restored = new Set<string>();
  private readonly controls = new Map<string, RunControl>();

  constructor(history: (channel: string) => readonly TaskLine[] = () => []) {
    this.history = history;
  }

  private recordsOf(channel: string): Map<string, SubagentRecord> {
    let records = this.records.get(channel);
    if (records === undefined) {
      records = new Map();
      this.records.set(channel, records);
    }
    return records;
  }

  private restoredRecordsOf(channel: string): Map<string, SubagentRecord> {
    if (this.restored.has(channel)) return this.recordsOf(channel);
    this.restored.add(channel);
    const merged = new Map<string, SubagentRecord>();
    for (const line of this.history(channel)) record(merged, line);
    for (const [id, live] of this.recordsOf(channel)) {
      merged.set(id, { ...live, description: merged.get(id)?.description ?? live.description });
    }
    this.records.set(channel, merged);
    return merged;
  }

  watch(
    channel: string,
    trace: TraceListener | undefined,
  ): { trace: TraceListener | undefined; control: NonNullable<BrainRequest["onControl"]> } {
    let held: RunControl | null = null;
    const traceAndRecord: TraceListener | undefined =
      trace === undefined
        ? undefined
        : (event: TraceEvent): void => {
            record(this.recordsOf(channel), event);
            trace(event);
          };
    return {
      trace: traceAndRecord,
      control: (control: RunControl | null): void => {
        if (control !== null) {
          held = control;
          this.controls.set(channel, control);
        } else if (this.controls.get(channel) === held) {
          this.controls.delete(channel);
        }
      },
    };
  }

  list(channel: string): SubagentView[] {
    const isRunning = this.controls.has(channel);
    return [...this.restoredRecordsOf(channel)].map(([id, { description, ended }]) => ({
      id,
      description,
      standing: ended ?? (isRunning ? "running" : "stopped"),
    }));
  }

  find(channel: string, id: string): SubagentView | null {
    return this.list(channel).find((spawned) => spawned.id === id) ?? null;
  }

  async stop(channel: string, id: string): Promise<Stopped> {
    const control = this.controls.get(channel);
    if (control === undefined) return "idle";
    const spawned = this.find(channel, id);
    if (spawned === null) return "unknown";
    if (spawned.standing !== "running") return "over";
    await control.stopTask(id);
    return "stopped";
  }
}
