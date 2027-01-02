import type { Chip, GraphEdge, GraphRow, Scale } from "./commit_graph.ts";
import { laneAt } from "./commit_graph.ts";

const RIGHT_MARGIN_PX = 2;

export const graphWidth = (lanes: number, scale: Scale): number =>
  laneAt(lanes - 1, scale) + scale.lane / 2 + RIGHT_MARGIN_PX;

const isSameLine = (first: GraphEdge, second: GraphEdge): boolean =>
  first.from === second.from && first.into === second.into && first.hue === second.hue;

export const isSameGraphRow = (first: GraphRow, second: GraphRow): boolean =>
  first.lane === second.lane &&
  first.hue === second.hue &&
  first.lines.length === second.lines.length &&
  first.lines.every((line: GraphEdge, index: number): boolean =>
    isSameLine(line, second.lines[index]),
  );

const isSameChip = (first: Chip, second: Chip): boolean =>
  first.ref.ref === second.ref.ref &&
  first.ref.name === second.ref.name &&
  first.ref.kind === second.ref.kind &&
  first.ref.follows?.name === second.ref.follows?.name &&
  first.here === second.here &&
  first.same === second.same;

export const areSameChips = (first: readonly Chip[] = [], second: readonly Chip[] = []): boolean =>
  first.length === second.length &&
  first.every((chip: Chip, index: number): boolean => isSameChip(chip, second[index]));
