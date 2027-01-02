type Tag = "replace" | "delete" | "insert" | "equal";
export interface Edit {
  readonly tag: Tag;
  readonly oldStart: number;
  readonly oldEnd: number;
  readonly newStart: number;
  readonly newEnd: number;
}

interface Block {
  aStart: number;
  bStart: number;
  size: number;
}

interface Ranges {
  readonly aStart: number;
  readonly aEnd: number;
  readonly bStart: number;
  readonly bEnd: number;
}

const AUTOJUNK_MIN_LINES: number = 200;
const POPULAR_PERCENT: number = 1;

export type FileDiff = { file: string; removed: string[]; added: string[] };

function mergeAdjacent(matching: readonly Block[]): Block[] {
  const merged: Block[] = [];
  for (const block of matching) {
    const last = merged.at(-1);
    const continuesLast =
      last !== undefined &&
      last.aStart + last.size === block.aStart &&
      last.bStart + last.size === block.bStart;
    if (continuesLast) last.size += block.size;
    else merged.push({ ...block });
  }
  return merged;
}

function gapTag(isInA: boolean, isInB: boolean): Tag | null {
  if (isInA && isInB) return "replace";
  if (isInA) return "delete";
  return isInB ? "insert" : null;
}

export class SequenceMatcher {
  private readonly oldLines: string[];
  private readonly newLines: string[];
  private readonly positionsInB: Map<string, number[]> = new Map<string, number[]>();
  private blocks: Block[] | null = null;
  private found: Edit[] | null = null;

  constructor(
    oldLines: string[],
    newLines: string[],
    { isAutojunk = true }: { readonly isAutojunk?: boolean } = {},
  ) {
    this.oldLines = oldLines;
    this.newLines = newLines;
    this.indexLines();
    if (isAutojunk) this.dropPopularLines();
  }

  private indexLines(): void {
    this.newLines.forEach((line: string, position: number): void => {
      const positions = this.positionsInB.get(line);
      if (positions) positions.push(position);
      else this.positionsInB.set(line, [position]);
    });
  }

  private dropPopularLines(): void {
    if (this.newLines.length < AUTOJUNK_MIN_LINES) return;
    const popularThreshold = Math.floor((this.newLines.length * POPULAR_PERCENT) / 100) + 1;
    for (const [line, positions] of [...this.positionsInB]) {
      if (positions.length > popularThreshold) this.positionsInB.delete(line);
    }
  }

  private longestIndexedMatch({ aStart, aEnd, bStart, bEnd }: Ranges): Block {
    const best: Block = { aStart, bStart, size: 0 };
    let runLengthByB = new Map<number, number>();
    for (let i = aStart; i < aEnd; i++) {
      const nextRunLengthByB = new Map<number, number>();
      for (const j of this.positionsInB.get(this.oldLines[i]) ?? []) {
        if (j < bStart) continue;
        if (j >= bEnd) break;
        const size = (runLengthByB.get(j - 1) ?? 0) + 1;
        nextRunLengthByB.set(j, size);
        if (size <= best.size) continue;
        best.aStart = i - size + 1;
        best.bStart = j - size + 1;
        best.size = size;
      }
      runLengthByB = nextRunLengthByB;
    }
    return best;
  }

  private findLongestMatch(ranges: Ranges): Block {
    const best = this.longestIndexedMatch(ranges);
    this.growBackward(best, ranges);
    this.growForward(best, ranges);
    return best;
  }

  private growBackward(block: Block, { aStart, bStart }: Ranges): void {
    while (
      block.aStart > aStart &&
      block.bStart > bStart &&
      this.oldLines[block.aStart - 1] === this.newLines[block.bStart - 1]
    ) {
      block.aStart--;
      block.bStart--;
      block.size++;
    }
  }

  private growForward(block: Block, { aEnd, bEnd }: Ranges): void {
    while (
      block.aStart + block.size < aEnd &&
      block.bStart + block.size < bEnd &&
      this.oldLines[block.aStart + block.size] === this.newLines[block.bStart + block.size]
    ) {
      block.size++;
    }
  }

  private findMatches(): Block[] {
    const pending: Ranges[] = [
      { aStart: 0, aEnd: this.oldLines.length, bStart: 0, bEnd: this.newLines.length },
    ];
    const matching: Block[] = [];
    for (let ranges = pending.pop(); ranges !== undefined; ranges = pending.pop()) {
      const { aStart, aEnd, bStart, bEnd } = ranges;
      const match = this.findLongestMatch(ranges);
      if (match.size === 0) continue;
      matching.push(match);
      if (aStart < match.aStart && bStart < match.bStart) {
        pending.push({ aStart, aEnd: match.aStart, bStart, bEnd: match.bStart });
      }
      const aAfter = match.aStart + match.size;
      const bAfter = match.bStart + match.size;
      if (aAfter < aEnd && bAfter < bEnd) {
        pending.push({ aStart: aAfter, aEnd, bStart: bAfter, bEnd });
      }
    }
    return matching;
  }

  private getMatchingBlocks(): Block[] {
    if (this.blocks) return this.blocks;
    const matching = this.findMatches().sort(
      (first, second) => first.aStart - second.aStart || first.bStart - second.bStart,
    );
    const end: Block = { aStart: this.oldLines.length, bStart: this.newLines.length, size: 0 };
    this.blocks = [...mergeAdjacent(matching), end];
    return this.blocks;
  }

  edits(): Edit[] {
    if (this.found) return this.found;
    const found: Edit[] = [];
    let oldEnd = 0;
    let newEnd = 0;
    for (const { aStart, bStart, size } of this.getMatchingBlocks()) {
      const tag = gapTag(oldEnd < aStart, newEnd < bStart);
      if (tag !== null) {
        found.push({ tag, oldStart: oldEnd, oldEnd: aStart, newStart: newEnd, newEnd: bStart });
      }
      oldEnd = aStart + size;
      newEnd = bStart + size;
      if (size > 0) {
        found.push({ tag: "equal", oldStart: aStart, oldEnd, newStart: bStart, newEnd });
      }
    }
    this.found = found;
    return found;
  }
}
