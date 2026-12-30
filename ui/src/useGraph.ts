import { useMemo } from "react";
import { type Chip, chipsAt, type GraphRow, graphRows } from "./commit_graph.ts";
import type { Git } from "./useGit.ts";

export type Graph = { rows: GraphRow[]; chips: Map<string, Chip[]> };

export function useGraph(git: Git): Graph {
  const { commits, refs, branch } = git;
  const rows = useMemo((): GraphRow[] => graphRows(commits), [commits]);
  const chips = useMemo((): Map<string, Chip[]> => chipsAt(refs, branch), [refs, branch]);
  return { rows, chips };
}
