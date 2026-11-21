/**
 * The part of Python's `difflib` the harness uses: `SequenceMatcher` over lists of lines
 * (no `isjunk`, so only the autojunk rule marks lines as junk) and `unifiedDiff`.
 */

export type Opcode = [tag: string, i1: number, i2: number, j1: number, j2: number];
type Block = [i: number, j: number, size: number];

export class SequenceMatcher {
  private a: string[];
  private b: string[];
  private b2j = new Map<string, number[]>();
  private blocks: Block[] | null = null;
  private ops: Opcode[] | null = null;

  /** `difflib.SequenceMatcher(None, a, b, autojunk)`. */
  constructor(a: string[], b: string[], autojunk = true) {
    this.a = a;
    this.b = b;
    b.forEach((elt, j) => {
      const list = this.b2j.get(elt);
      if (list) list.push(j);
      else this.b2j.set(elt, [j]);
    });
    // a line that fills more than 1% of a long `b` is "popular": it is not matched on
    if (autojunk && b.length >= 200) {
      const ntest = Math.floor(b.length / 100) + 1;
      for (const [elt, idxs] of [...this.b2j]) if (idxs.length > ntest) this.b2j.delete(elt);
    }
  }

  findLongestMatch(alo: number, ahi: number, blo: number, bhi: number): Block {
    const { a, b } = this;
    let [besti, bestj, bestsize] = [alo, blo, 0];
    let j2len = new Map<number, number>();
    for (let i = alo; i < ahi; i++) {
      const newj2len = new Map<number, number>();
      for (const j of this.b2j.get(a[i]) ?? []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) ?? 0) + 1;
        newj2len.set(j, k);
        if (k > bestsize) [besti, bestj, bestsize] = [i - k + 1, j - k + 1, k];
      }
      j2len = newj2len;
    }
    // popular lines were left out of b2j: grow the match over them
    while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) {
      besti--;
      bestj--;
      bestsize++;
    }
    while (
      besti + bestsize < ahi &&
      bestj + bestsize < bhi &&
      a[besti + bestsize] === b[bestj + bestsize]
    ) {
      bestsize++;
    }
    return [besti, bestj, bestsize];
  }

  getMatchingBlocks(): Block[] {
    if (this.blocks) return this.blocks;
    const queue: [number, number, number, number][] = [[0, this.a.length, 0, this.b.length]];
    const matching: Block[] = [];
    while (queue.length > 0) {
      const [alo, ahi, blo, bhi] = queue.pop() as [number, number, number, number];
      const [i, j, k] = this.findLongestMatch(alo, ahi, blo, bhi);
      if (k > 0) {
        matching.push([i, j, k]);
        if (alo < i && blo < j) queue.push([alo, i, blo, j]);
        if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
      }
    }
    matching.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
    const blocks: Block[] = [];
    let [i1, j1, k1] = [0, 0, 0];
    for (const [i2, j2, k2] of matching) {
      if (i1 + k1 === i2 && j1 + k1 === j2) {
        k1 += k2;
      } else {
        if (k1 > 0) blocks.push([i1, j1, k1]);
        [i1, j1, k1] = [i2, j2, k2];
      }
    }
    if (k1 > 0) blocks.push([i1, j1, k1]);
    blocks.push([this.a.length, this.b.length, 0]);
    this.blocks = blocks;
    return blocks;
  }

  getOpcodes(): Opcode[] {
    if (this.ops) return this.ops;
    const ops: Opcode[] = [];
    let [i, j] = [0, 0];
    for (const [ai, bj, size] of this.getMatchingBlocks()) {
      let tag = "";
      if (i < ai && j < bj) tag = "replace";
      else if (i < ai) tag = "delete";
      else if (j < bj) tag = "insert";
      if (tag !== "") ops.push([tag, i, ai, j, bj]);
      [i, j] = [ai + size, bj + size];
      if (size > 0) ops.push(["equal", ai, i, bj, j]);
    }
    this.ops = ops;
    return ops;
  }

  getGroupedOpcodes(n = 3): Opcode[][] {
    let codes = this.getOpcodes().map((c): Opcode => [...c]);
    if (codes.length === 0) codes = [["equal", 0, 1, 0, 1]];
    if (codes[0][0] === "equal") {
      const [tag, i1, i2, j1, j2] = codes[0];
      codes[0] = [tag, Math.max(i1, i2 - n), i2, Math.max(j1, j2 - n), j2];
    }
    const last = codes.length - 1;
    if (codes[last][0] === "equal") {
      const [tag, i1, i2, j1, j2] = codes[last];
      codes[last] = [tag, i1, Math.min(i2, i1 + n), j1, Math.min(j2, j1 + n)];
    }
    const groups: Opcode[][] = [];
    let group: Opcode[] = [];
    for (const [tag, a1, a2, b1, b2] of codes) {
      let [i1, j1] = [a1, b1];
      if (tag === "equal" && a2 - a1 > n + n) {
        group.push([tag, i1, Math.min(a2, i1 + n), j1, Math.min(b2, j1 + n)]);
        groups.push(group);
        group = [];
        [i1, j1] = [Math.max(i1, a2 - n), Math.max(j1, b2 - n)];
      }
      group.push([tag, i1, a2, j1, b2]);
    }
    if (group.length > 0 && !(group.length === 1 && group[0][0] === "equal")) groups.push(group);
    return groups;
  }
}

function formatRange(start: number, stop: number): string {
  let beginning = start + 1;
  const length = stop - start;
  if (length === 1) return `${beginning}`;
  if (length === 0) beginning--;
  return `${beginning},${length}`;
}

/** `list(difflib.unified_diff(a, b, fromfile, tofile, n=n))`: header and hunk lines end in "\n", changed lines do not. */
export function unifiedDiff(a: string[], b: string[], fromfile = "", tofile = "", n = 3): string[] {
  const out: string[] = [];
  for (const group of new SequenceMatcher(a, b).getGroupedOpcodes(n)) {
    if (out.length === 0) {
      out.push(`--- ${fromfile}\n`, `+++ ${tofile}\n`);
    }
    const first = group[0];
    const last = group[group.length - 1];
    out.push(`@@ -${formatRange(first[1], last[2])} +${formatRange(first[3], last[4])} @@\n`);
    for (const [tag, i1, i2, j1, j2] of group) {
      if (tag === "equal") {
        for (const line of a.slice(i1, i2)) out.push(` ${line}`);
        continue;
      }
      if (tag === "replace" || tag === "delete")
        for (const line of a.slice(i1, i2)) out.push(`-${line}`);
      if (tag === "replace" || tag === "insert")
        for (const line of b.slice(j1, j2)) out.push(`+${line}`);
    }
  }
  return out;
}
