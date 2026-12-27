/** The words and data of the slip that puts a chat's change to a human: its files, what the checks said, what to look at first. */
import { type CheckResult, text as checksText } from "../core/flow.ts";
import type { ChangeData, CopyView } from "../core/wire.ts";

/** What of a change the slip tells (a `ChatChange` has all of it). */
export interface SlipView {
  id: number;
  files: { file: string; removed: number; added: number; endings?: number }[];
  held: string[];
  hints: string[];
  rounds: { results: CheckResult[] }[];
  turns: number;
}

/**
 * The slip of `change`. `stale`: the developer wrote after the last round of checks. `ended`:
 * how the last turn ended, when it is worth saying (`""`: nothing). `copy`: the copy it is in, or null.
 */
export function changeSlip(
  change: SlipView,
  { stale, ended, copy }: { stale: boolean; ended: string; copy: CopyView | null },
): { text: string; data: ChangeData } {
  const { files, rounds } = change;
  const sum = files.reduce(
    (n, f) => ({ removed: n.removed + f.removed, added: n.added + f.added }),
    { removed: 0, added: 0 },
  );
  const lines = [
    `Change #${change.id}: ${files.length} file${files.length === 1 ? "" : "s"}` +
      ` (+${sum.added} -${sum.removed}), ${change.turns} turn${change.turns === 1 ? "" : "s"}`,
    ...files.map((f) => {
      const eol = f.endings
        ? `, line endings of ${f.endings} line${f.endings === 1 ? "" : "s"}`
        : "";
      return `- ${f.file} (+${f.added} -${f.removed}${eol})`;
    }),
  ];
  const last = rounds.at(-1);
  if (last === undefined) lines.push("", "No checks ran on it.");
  else {
    const note = stale ? " (the developer wrote after them)" : "";
    lines.push("", `Checks, round ${rounds.length}${note}:`, checksText(last.results));
  }
  if (change.held.length > 0)
    lines.push("", "Look at these first:", ...change.held.map((h) => `- ${h}`));
  if (change.hints.length > 0) lines.push("", "Also:", ...change.hints.map((h) => `- ${h}`));
  if (ended !== "") lines.push("", `(${ended})`);
  if (copy !== null)
    lines.push(
      "",
      `It is in this task's own copy (${copy.branch}): Approve brings it into your folder.`,
    );
  return {
    text: lines.join("\n"),
    data: {
      id: change.id,
      files,
      held: change.held,
      hints: change.hints,
      checks: (last?.results ?? []).map((c) => ({ name: c.name, ok: c.ok })),
      rounds: rounds.length,
      turns: change.turns,
      ...(copy === null ? {} : { copy }),
    },
  };
}
