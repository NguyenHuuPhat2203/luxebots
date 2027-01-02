import {
  filesDisjoint,
  type DependentTask,
  sharedFile,
  unknownDependencies,
  waveOf,
} from "../../src/core/plan_rules.ts";

const DEFAULT_MODEL = "default";

export const PLAN_ROLES: readonly string[] = ["ai-engineer", "software-engineer", "ui-engineer"];
export const PLAN_MODELS: readonly string[] = [DEFAULT_MODEL, "haiku", "sonnet", "opus"];

export interface DraftTask {
  readonly id: string;
  readonly role: string;
  readonly model: string;
  readonly instruction: string;
  readonly dependsOn: readonly string[];
  readonly files: readonly string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const textIn = (value: unknown): string => (typeof value === "string" ? value : "");

const textsIn = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

export function draftOf(data: Record<string, unknown> | null | undefined): DraftTask[] {
  const entries: unknown = data?.tasks;
  if (!Array.isArray(entries)) return [];
  return entries.filter(isRecord).map((entry) => ({
    id: textIn(entry.id),
    role: textIn(entry.role),
    model: textIn(entry.model) || DEFAULT_MODEL,
    instruction: textIn(entry.instruction),
    dependsOn: textsIn(entry.dependsOn),
    files: textsIn(entry.files),
  }));
}

const taskOutput = ({
  id,
  role,
  instruction,
  dependsOn,
  files,
  model,
}: DraftTask): Record<string, unknown> => ({
  id,
  role,
  instruction,
  dependsOn,
  files,
  ...(model === DEFAULT_MODEL ? {} : { model }),
});

export function outputOf(
  data: Record<string, unknown>,
  tasks: readonly DraftTask[],
): Record<string, unknown> {
  return { ...data, tasks: tasks.map(taskOutput) };
}

export function sameTasks(first: readonly DraftTask[], second: readonly DraftTask[]): boolean {
  return JSON.stringify(first.map(taskOutput)) === JSON.stringify(second.map(taskOutput));
}

const hasCycle = (tasks: readonly DependentTask[]): boolean =>
  waveOf(tasks).size < new Set(tasks.map((task) => task.id)).size;

export interface PlanProblem {
  readonly taskId: string | null;
  readonly text: string;
}

export function problemsOf(tasks: readonly DraftTask[]): PlanProblem[] {
  if (tasks.length === 0) return [{ taskId: null, text: "a plan needs at least one task" }];
  const problems: PlanProblem[] = [];
  const ids = new Set<string>(tasks.map((task) => task.id));
  const seen = new Set<string>();
  for (const [index, task] of tasks.entries()) {
    const name: string = task.id || `Task ${index + 1}`;
    const report = (text: string): number => problems.push({ taskId: task.id, text });
    if (!task.id) report(`${name} needs an id`);
    else if (seen.has(task.id)) report(`${name} is the id of more than one task`);
    seen.add(task.id);
    if (!PLAN_ROLES.includes(task.role)) report(`${name} needs a coder as its agent`);
    if (!task.instruction.trim()) report(`${name} does not say what to do`);
    for (const unknown of unknownDependencies(task, ids)) {
      report(`${name} runs after ${unknown}, which is not a task`);
    }
  }
  if (hasCycle(tasks)) problems.push({ taskId: null, text: "dependency cycle" });
  return problems;
}

export interface Link {
  readonly from: string;
  readonly to: string;
}

export function linksOf(tasks: readonly Pick<DraftTask, "id" | "dependsOn">[]): Link[] {
  const ids = new Set<string>(tasks.map((task) => task.id));
  return tasks.flatMap((task) =>
    [...new Set(task.dependsOn)]
      .filter((from) => ids.has(from))
      .map((from) => ({ from, to: task.id })),
  );
}

const withLink = (tasks: readonly DraftTask[], link: Link): DraftTask[] =>
  tasks.map((task) =>
    task.id === link.to ? { ...task, dependsOn: [...task.dependsOn, link.from] } : task,
  );

export function canLink(tasks: readonly DraftTask[], link: Link): boolean {
  const target: DraftTask | undefined = tasks.find((task) => task.id === link.to);
  return (
    target !== undefined &&
    link.from !== link.to &&
    tasks.some((task) => task.id === link.from) &&
    !target.dependsOn.includes(link.from) &&
    !hasCycle(withLink(tasks, link))
  );
}

export function linked(tasks: readonly DraftTask[], link: Link): DraftTask[] {
  return canLink(tasks, link) ? withLink(tasks, link) : [...tasks];
}

export function unlinked(tasks: readonly DraftTask[], link: Link): DraftTask[] {
  return tasks.map((task) =>
    task.id === link.to
      ? { ...task, dependsOn: task.dependsOn.filter((id) => id !== link.from) }
      : task,
  );
}

export function withNewTask(tasks: readonly DraftTask[]): DraftTask[] {
  const ids = new Set<string>(tasks.map((task) => task.id));
  let number: number = tasks.length + 1;
  while (ids.has(`t${number}`)) number += 1;
  const added: DraftTask = {
    id: `t${number}`,
    role: "software-engineer",
    model: DEFAULT_MODEL,
    instruction: "",
    dependsOn: [],
    files: [],
  };
  return [...tasks, added];
}

export function withoutTask(tasks: readonly DraftTask[], id: string): DraftTask[] {
  return tasks
    .filter((task) => task.id !== id)
    .map((task) => ({ ...task, dependsOn: task.dependsOn.filter((other) => other !== id) }));
}

export function withChange(
  tasks: readonly DraftTask[],
  id: string,
  change: Partial<DraftTask>,
): DraftTask[] {
  const renamed: string = change.id ?? id;
  return tasks.map((task) => {
    if (task.id === id) return { ...task, ...change };
    if (renamed === id) return task;
    return { ...task, dependsOn: task.dependsOn.map((other) => (other === id ? renamed : other)) };
  });
}

export interface TurnPair {
  readonly first: string;
  readonly second: string;
  readonly file: string | null;
}

type OrderedTask = Pick<DraftTask, "id" | "dependsOn">;

function earlierThan(tasks: readonly OrderedTask[]): Map<string, ReadonlySet<string>> {
  const direct = new Map<string, readonly string[]>(tasks.map((task) => [task.id, task.dependsOn]));
  return new Map(
    tasks.map((task) => {
      const earlier = new Set<string>(task.dependsOn);
      for (const id of earlier) {
        for (const before of direct.get(id) ?? []) earlier.add(before);
      }
      return [task.id, earlier];
    }),
  );
}

export function turnPairs(
  tasks: readonly Pick<DraftTask, "id" | "dependsOn" | "files">[],
): TurnPair[] {
  const earlier = earlierThan(tasks);
  return tasks.flatMap((task, index) =>
    tasks
      .slice(index + 1)
      .filter(
        (other) =>
          !earlier.get(task.id)?.has(other.id) &&
          !earlier.get(other.id)?.has(task.id) &&
          !filesDisjoint(task, other),
      )
      .map((other) => ({ first: task.id, second: other.id, file: sharedFile(task, other) })),
  );
}

export interface Place {
  readonly column: number;
  readonly row: number;
}

export interface Layout {
  readonly places: ReadonlyMap<string, Place>;
  readonly columns: number;
  readonly rows: number;
}

export function layoutOf(tasks: readonly OrderedTask[]): Layout {
  const waves = waveOf(tasks);
  const lastColumn: number = [...waves.values()].reduce(
    (last, wave) => Math.max(last, wave + 1),
    0,
  );
  const filled = new Map<number, number>();
  const places = new Map<string, Place>();
  let columns = 0;
  let rows = 0;
  for (const task of tasks) {
    const column: number = waves.get(task.id) ?? lastColumn;
    const row: number = filled.get(column) ?? 0;
    filled.set(column, row + 1);
    places.set(task.id, { column, row });
    columns = Math.max(columns, column + 1);
    rows = Math.max(rows, row + 1);
  }
  return { places, columns, rows };
}
