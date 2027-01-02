export interface DependentTask {
  readonly id: string;
  readonly dependsOn: readonly string[];
}

export interface FiledTask {
  readonly files: readonly string[];
}

export function normalizedPath(path: string): string {
  const forward: string = path.replaceAll("\\", "/");
  const relative: string = forward.startsWith("./") ? forward.slice(2) : forward;
  return relative.replace(/\/+$/, "").toLowerCase();
}

export function pathsOverlap(first: string, second: string): boolean {
  return (
    first === second ||
    first.endsWith(`/${second}`) ||
    second.endsWith(`/${first}`) ||
    first.startsWith(`${second}/`) ||
    second.startsWith(`${first}/`)
  );
}

export function filesDisjoint(task: FiledTask, other: FiledTask): boolean {
  if (task.files.length === 0 || other.files.length === 0) {
    return false;
  }
  return sharedFile(task, other) === null;
}

export function sharedFile(task: FiledTask, other: FiledTask): string | null {
  const otherPaths: string[] = other.files.map(normalizedPath);
  const shared: string | undefined = task.files.find((file: string): boolean => {
    const path: string = normalizedPath(file);
    return otherPaths.some((otherPath: string): boolean => pathsOverlap(path, otherPath));
  });
  return shared ?? null;
}

export function unknownDependencies(task: DependentTask, ids: ReadonlySet<string>): string[] {
  return [...new Set(task.dependsOn)].filter((id: string): boolean => !ids.has(id)).sort();
}

export function readyTasks<Task extends DependentTask>(
  tasks: readonly Task[],
  done: ReadonlySet<string>,
): Task[] {
  return tasks.filter(
    (task: Task): boolean =>
      !done.has(task.id) && task.dependsOn.every((id: string): boolean => done.has(id)),
  );
}

export function waveOf(tasks: readonly DependentTask[]): Map<string, number> {
  const ids = new Set<string>(tasks.map((task: DependentTask): string => task.id));
  const waves = new Map<string, number>();
  let pending: readonly DependentTask[] = tasks;
  for (let wave = 0; pending.length > 0; wave += 1) {
    const next: DependentTask[] = pending.filter((task: DependentTask): boolean =>
      task.dependsOn.every((id: string): boolean => waves.has(id) || !ids.has(id)),
    );
    if (next.length === 0) break;
    for (const task of next) {
      waves.set(task.id, wave);
    }
    pending = pending.filter((task: DependentTask): boolean => !waves.has(task.id));
  }
  return waves;
}

export function isAcyclic(tasks: readonly DependentTask[]): boolean {
  return waveOf(tasks).size === tasks.length;
}
