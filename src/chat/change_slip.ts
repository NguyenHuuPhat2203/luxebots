import { type CheckResult, text as checksText } from "../core/flow.ts";
import type { ChangeData, CopyView } from "../core/wire.ts";

export interface SlipView {
  id: number;
  files: { file: string; removed: number; added: number; endings?: number }[];
  held: string[];
  hints: string[];
  rounds: { results: CheckResult[] }[];
  turns: number;
}

export interface SlipContext {
  readonly stale: boolean;
  readonly ended: string;
  readonly copy: CopyView | null;
}

const counted = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

function fileLine({ file, added, removed, endings }: SlipView["files"][number]): string {
  const lineEndings = endings ? `, line endings of ${counted(endings, "line")}` : "";
  return `- ${file} (+${added} -${removed}${lineEndings})`;
}

function headingLines(change: SlipView): string[] {
  const { files, turns } = change;
  const total = files.reduce(
    (sum, file) => ({ removed: sum.removed + file.removed, added: sum.added + file.added }),
    { removed: 0, added: 0 },
  );
  return [
    `Change #${change.id}: ${counted(files.length, "file")} (+${total.added} -${total.removed}), ${counted(turns, "turn")}`,
    ...files.map(fileLine),
  ];
}

function checkLines({ rounds }: SlipView, isStale: boolean): string[] {
  const last = rounds.at(-1);
  if (last === undefined) return ["", "No checks ran on it."];
  const note = isStale ? " (the developer wrote after them)" : "";
  return ["", `Checks, round ${rounds.length}${note}:`, checksText(last.results)];
}

function listedLines(title: string, items: readonly string[]): string[] {
  return items.length > 0 ? ["", title, ...items.map((item) => `- ${item}`)] : [];
}

export function changeSlip(
  change: SlipView,
  { stale, ended, copy }: SlipContext,
): { text: string; data: ChangeData } {
  const { files, rounds, held, hints, turns, id } = change;
  const lines = [
    ...headingLines(change),
    ...checkLines(change, stale),
    ...listedLines("Look at these first:", held),
    ...listedLines("Also:", hints),
    ...(ended !== "" ? ["", `(${ended})`] : []),
    ...(copy !== null
      ? ["", `It is in this task's own copy (${copy.branch}): Approve brings it into your folder.`]
      : []),
  ];
  return {
    text: lines.join("\n"),
    data: {
      id,
      files,
      held,
      hints,
      checks: (rounds.at(-1)?.results ?? []).map(({ name, ok }) => ({ name, ok })),
      rounds: rounds.length,
      turns,
      ...(copy === null ? {} : { copy }),
    },
  };
}
