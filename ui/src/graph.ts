// The history as the Git pane draws it: pure, no React and no DOM, so node checks it (tests/ui/graph.test.ts).
import type { GitCommit, GitRef } from "../../src/core/wire.ts";

/** A line of one row of the graph, from a lane at its top or its dot to a lane at its bottom or its dot (`null`: the dot). */
export type Line = { from: number | null; to: number | null; hue: number };
/** A commit's row: the lane its dot is in, and the lines that pass, reach or leave it. */
export type GraphRow = { lane: number; hue: number; lines: Line[]; lanes: number };

/** How many colours the lanes take turns with (`--g0` … in git.css). */
export const HUES = 6;

/**
 * The commits (children before parents) as rows. A lane is a line on its way down to a commit that has not come yet: a
 * commit takes the leftmost lane that waits for it, the others that do join it there; its first parent goes on in the
 * same lane and colour, each further one has a lane of its own. A lane never moves, and one that ended is used again.
 */
export function graphRows(commits: readonly GitCommit[]): GraphRow[] {
  const lanes: ({ id: string; hue: number } | null)[] = [];
  let hues = 0;
  const free = () => {
    const i = lanes.indexOf(null);
    return i < 0 ? lanes.length : i;
  };
  return commits.map((c) => {
    const waiting = lanes.findIndex((l) => l?.id === c.id);
    const lane = waiting < 0 ? free() : waiting;
    const hue = lanes[lane]?.hue ?? hues++ % HUES;
    const lines: Line[] = [];
    const width = Math.max(lanes.length, lane + 1);
    for (const [i, l] of lanes.entries()) {
      if (l === null) continue;
      const here = l.id === c.id;
      lines.push({ from: i, to: here ? null : i, hue: l.hue });
      if (here) lanes[i] = null;
    }
    for (const [nth, id] of c.parents.entries()) {
      const joined = lanes.findIndex((l) => l?.id === id); // a line waits for this parent already
      const at = joined >= 0 ? joined : nth === 0 ? lane : free();
      if (joined < 0) lanes[at] = { id, hue: nth === 0 ? hue : hues++ % HUES };
      lines.push({ from: null, to: at, hue: nth === 0 ? hue : (lanes[at]?.hue ?? hue) });
    }
    const wide = Math.max(width, lanes.length);
    while (lanes.length > 0 && lanes.at(-1) === null) lanes.pop();
    return { lane, hue, lines, lanes: wide };
  });
}

/** What a commit's row says of the branches and tags at it: a branch and the remote one of the same commit it follows are
 *  one chip (`same`). The branch the folder is on is first, then local ones, remote ones, tags. */
export type Chip = { ref: GitRef; here: boolean; same: boolean };
export function chipsAt(refs: readonly GitRef[], branch: string | null): Map<string, Chip[]> {
  const at = new Map<string, Chip[]>();
  const twins = new Set<string>();
  const byName = new Map(refs.map((r) => [`${r.kind}:${r.name}`, r]));
  const rank = (c: Chip) => (c.here ? 0 : { branch: 1, remote: 2, tag: 3 }[c.ref.kind]);
  const twinOf = (r: GitRef) => {
    const remote = r.kind === "branch" && r.follows && byName.get(`remote:${r.follows.name}`);
    return remote && remote.id === r.id ? remote.ref : undefined;
  };
  for (const r of refs) {
    const twin = twinOf(r);
    if (twin) twins.add(twin);
  }
  for (const r of refs) {
    if (twins.has(r.ref)) continue;
    const here = r.kind === "branch" && r.name === branch;
    at.set(r.id, [...(at.get(r.id) ?? []), { ref: r, here, same: twinOf(r) !== undefined }]);
  }
  for (const chips of at.values()) chips.sort((a, b) => rank(a) - rank(b));
  return at;
}

/** The branches as the list shows them, filtered by the words of `q`: those on this machine (the one the folder is on
 *  first), and the remote ones no branch here follows or is named after. */
export function branchLists(refs: readonly GitRef[], branch: string | null, q = "") {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (r: GitRef) => words.every((w) => r.name.toLowerCase().includes(w));
  const local = refs.filter((r) => r.kind === "branch");
  const followed = new Set(local.flatMap((r) => r.follows?.name ?? []));
  const names = new Set(local.map((r) => r.name));
  const own = (r: GitRef) => r.name.slice(r.name.indexOf("/") + 1);
  return {
    local: local.filter(hit).sort((a, b) => Number(b.name === branch) - Number(a.name === branch)),
    remote: refs.filter(
      (r) => r.kind === "remote" && !followed.has(r.name) && !names.has(own(r)) && hit(r),
    ),
  };
}

/** A commit's id as people write it. */
export const shortId = (id: string) => id.slice(0, 7);

/** A name a branch may have, out of what was typed: git takes no spaces. */
export const branchName = (typed: string) => typed.trim().replace(/\s+/g, "-");
