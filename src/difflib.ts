/**
 * The part of Python's `difflib` the harness uses: `SequenceMatcher` over lists of lines
 * (no `isjunk`, so only the autojunk rule marks lines as junk).
 */

type Opcode = [
  tag: "replace" | "delete" | "insert" | "equal",
  i1: number,
  i2: number,
  j1: number,
  j2: number,
];
type Block = [i: number, j: number, size: number];

/** A kept file's path, the lines a task removed from it and the lines it added. */
export type FileDiff = { file: string; removed: string[]; added: string[] };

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

  private findLongestMatch(alo: number, ahi: number, blo: number, bhi: number): Block {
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

  private getMatchingBlocks(): Block[] {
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
      const tag = i < ai && j < bj ? "replace" : i < ai ? "delete" : j < bj ? "insert" : null;
      if (tag !== null) ops.push([tag, i, ai, j, bj]);
      [i, j] = [ai + size, bj + size];
      if (size > 0) ops.push(["equal", ai, i, bj, j]);
    }
    this.ops = ops;
    return ops;
  }
}
