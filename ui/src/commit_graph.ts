import type { GitCommit, GitRef } from "../../src/core/wire.ts";

const LANES_KEPT_APART: number = 6;

export type GraphEdge = { from: number | null; into: number | null; hue: number };
export type GraphRow = { lane: number; hue: number; lines: GraphEdge[]; lanes: number };

export const HUES: number = 6;

type Lane = { id: string; hue: number } | null;

class Lanes {
  readonly open: Lane[] = [];
  private huesTaken: number = 0;

  freshHue(): number {
    if (this.huesTaken === 0) return this.huesTaken++;
    return 1 + ((this.huesTaken++ - 1) % (HUES - 1));
  }

  firstFree(): number {
    const index: number = this.open.indexOf(null);
    return index < 0 ? this.open.length : index;
  }

  waitingFor(id: string): number {
    return this.open.findIndex((lane: Lane): boolean => lane?.id === id);
  }

  arrive(id: string): GraphEdge[] {
    const edges: GraphEdge[] = [];
    for (const [index, lane] of this.open.entries()) {
      if (lane === null) continue;
      const isHere: boolean = lane.id === id;
      edges.push({ from: index, into: isHere ? null : index, hue: lane.hue });
      if (isHere) this.open[index] = null;
    }
    return edges;
  }

  leave(parents: readonly string[], lane: number, hue: number): GraphEdge[] {
    return parents.map((id: string, order: number): GraphEdge => {
      const isFirst: boolean = order === 0;
      const joined: number = isFirst && lane < LANES_KEPT_APART ? -1 : this.waitingFor(id);
      if (joined >= 0) {
        return { from: null, into: joined, hue: isFirst ? hue : (this.open[joined]?.hue ?? hue) };
      }
      const target: number = isFirst ? lane : this.firstFree();
      const targetHue: number = isFirst ? hue : this.freshHue();
      this.open[target] = { id, hue: targetHue };
      return { from: null, into: target, hue: targetHue };
    });
  }

  trim(): void {
    while (this.open.length > 0 && this.open.at(-1) === null) this.open.pop();
  }
}

function graphRow(lanes: Lanes, commit: GitCommit): GraphRow {
  const waiting: number = lanes.waitingFor(commit.id);
  const lane: number = waiting < 0 ? lanes.firstFree() : waiting;
  const hue: number = lanes.open[lane]?.hue ?? lanes.freshHue();
  const width: number = Math.max(lanes.open.length, lane + 1);
  const lines: GraphEdge[] = [
    ...lanes.arrive(commit.id),
    ...lanes.leave(commit.parents, lane, hue),
  ];
  const widest: number = Math.max(width, lanes.open.length);
  lanes.trim();
  return { lane, hue, lines, lanes: widest };
}

export function graphRows(commits: readonly GitCommit[]): GraphRow[] {
  const lanes: Lanes = new Lanes();
  return commits.map((commit: GitCommit): GraphRow => graphRow(lanes, commit));
}

export function room(rows: readonly GraphRow[], near = 8): number[] {
  return rows.map((_, index: number): number =>
    Math.max(...rows.slice(Math.max(0, index - near), index + near + 1).map((row) => row.lanes)),
  );
}

export type Scale = { row: number; lane: number };

export const laneAt = (lane: number, scale: Scale): number =>
  scale.lane / 2 + 2 + lane * scale.lane;

export function linePath(edge: GraphEdge, dot: number, scale: Scale): string {
  const middle: number = scale.row / 2;
  const start: number = laneAt(edge.from ?? dot, scale);
  const end: number = laneAt(edge.into ?? dot, scale);
  if (start === end)
    return `M${start} ${edge.from === null ? middle : 0}V${edge.into === null ? middle : scale.row}`;
  const radius: number = Math.min(middle, scale.lane);
  const turn: number = Math.sign(end - start) * radius;
  return edge.into === null
    ? `M${start} 0V${middle - radius}Q${start} ${middle} ${start + turn} ${middle}H${end}`
    : `M${start} ${middle}H${end - turn}Q${end} ${middle} ${end} ${middle + radius}V${scale.row}`;
}

export type Chip = { ref: GitRef; here: boolean; same: boolean };

const KIND_RANK: Record<GitRef["kind"], number> = { branch: 1, remote: 2, tag: 3 };

const chipRank = (chip: Chip): number => (chip.here ? 0 : KIND_RANK[chip.ref.kind]);

function twinFinder(refs: readonly GitRef[]): (ref: GitRef) => string | undefined {
  const byName: Map<string, GitRef> = new Map(refs.map((ref) => [`${ref.kind}:${ref.name}`, ref]));
  return (ref: GitRef): string | undefined => {
    if (ref.kind !== "branch" || !ref.follows) return undefined;
    const remote: GitRef | undefined = byName.get(`remote:${ref.follows.name}`);
    return remote && remote.id === ref.id ? remote.ref : undefined;
  };
}

export function chipsAt(refs: readonly GitRef[], branch: string | null): Map<string, Chip[]> {
  const chipsById: Map<string, Chip[]> = new Map<string, Chip[]>();
  const twinOf: (ref: GitRef) => string | undefined = twinFinder(refs);
  const twins: Set<string | undefined> = new Set(refs.map(twinOf));
  for (const ref of refs) {
    if (twins.has(ref.ref)) continue;
    const here: boolean = ref.kind === "branch" && ref.name === branch;
    const chips: Chip[] = chipsById.get(ref.id) ?? [];
    chips.push({ ref, here, same: twinOf(ref) !== undefined });
    chipsById.set(ref.id, chips);
  }
  for (const chips of chipsById.values())
    chips.sort((left, right) => chipRank(left) - chipRank(right));
  return chipsById;
}

export function branchLists(
  refs: readonly GitRef[],
  branch: string | null,
  query = "",
): { local: GitRef[]; remote: GitRef[] } {
  const words: string[] = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (ref: GitRef): boolean =>
    words.every((word) => ref.name.toLowerCase().includes(word));
  const local: GitRef[] = refs.filter((ref) => ref.kind === "branch");
  const followed: Set<string> = new Set(local.flatMap((ref) => ref.follows?.name ?? []));
  const names: Set<string> = new Set(local.map((ref) => ref.name));
  const shortName = (ref: GitRef): string => ref.name.slice(ref.name.indexOf("/") + 1);
  return {
    local: local
      .filter(matches)
      .sort((left, right) => Number(right.name === branch) - Number(left.name === branch)),
    remote: refs.filter(
      (ref) =>
        ref.kind === "remote" &&
        !followed.has(ref.name) &&
        !names.has(shortName(ref)) &&
        matches(ref),
    ),
  };
}

const SHORT_ID_CHARS: number = 7;

export const shortId = (id: string): string => id.slice(0, SHORT_ID_CHARS);

export const branchName = (typed: string): string => typed.trim().replace(/\s+/g, "-");
