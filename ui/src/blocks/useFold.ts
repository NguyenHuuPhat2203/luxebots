import { clipRows } from "../blocks.ts";
import { useExpand } from "./expansion.tsx";

type FoldOptions = { edge?: "head" | "tail"; openMax?: number };

export type Fold<Line> = {
  isOpen: boolean;
  expand: () => void;
  shown: readonly Line[];
  hidden: number;
};

export function useFold<Line>(
  key: string,
  lines: readonly Line[],
  max: number,
  { edge = "head", openMax = lines.length }: FoldOptions = {},
): Fold<Line> {
  const { open, expand } = useExpand(key);
  const { shown, hidden } = clipRows(lines, open ? openMax : max, edge);
  return { isOpen: open, expand, shown, hidden };
}
