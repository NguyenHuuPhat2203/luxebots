import { type CheckResult, checksFileIn, signals } from "../core/flow.ts";
import type { Checks } from "../repo/checks.ts";
import { endingLines, type FileChange, type TaskUndo } from "../repo/undo.ts";
import type { ChangedFile, ChatChange } from "./change_store.ts";

export type ChangeSummary = Pick<ChatChange, "files" | "held" | "hints">;

export interface SummarySources {
  declared: Checks | null;
  dataAmong: (chat: string, files: string[]) => string[];
  notesFromOtherJobs: (chat: string, files: string[]) => string[];
}

export interface OpenChangeState {
  isAsked: boolean;
  isRaised: boolean;
  isSealed: boolean;
}

export class OpenChange {
  readonly record: ChatChange;
  readonly undo: TaskUndo;
  isAsked: boolean;
  isRaised: boolean;
  isSealed: boolean;
  endNote: string = "";
  checkedStamp: string | null = null;

  constructor(record: ChatChange, undo: TaskUndo, state: OpenChangeState) {
    this.record = record;
    this.undo = undo;
    this.isAsked = state.isAsked;
    this.isRaised = state.isRaised;
    this.isSealed = state.isSealed;
  }

  currentCheckResults(): CheckResult[] | null {
    const last = this.record.rounds.at(-1);
    return last !== undefined && this.checkedStamp === this.undo.changedContentKey()
      ? last.results
      : null;
  }

  summarize(sources: SummarySources): ChangeSummary {
    const files: string[] = this.undo.changed();
    if (files.length === 0) return { files: [], held: [], hints: [] };
    const diffs = new Map<string, FileChange>(this.undo.diffs().map((diff) => [diff.file, diff]));
    const seen = signals([...diffs.values()]);
    return {
      files: files.map((file) => changedFile(file, diffs.get(file))),
      held: [...this.heldBecause(files, sources), ...seen.held, ...checksFileWarning(files)],
      hints: [...seen.hints, ...sources.notesFromOtherJobs(this.record.chat, files)],
    };
  }

  private heldBecause(files: string[], sources: SummarySources): string[] {
    const data: string[] = sources.dataAmong(this.record.chat, files);
    const dataReason: string[] =
      data.length > 0 ? [`changes data that was there before: ${data.join(", ")}`] : [];
    return [...dataReason, ...(sources.declared?.holdRules.reasonsToHold(files) ?? [])];
  }
}

function changedFile(file: string, diff: FileChange | undefined): ChangedFile {
  const endings: number = diff ? endingLines(diff.endings) : 0;
  return {
    file,
    removed: diff?.removed.length ?? 0,
    added: diff?.added.length ?? 0,
    ...(endings > 0 ? { endings } : {}),
  };
}

function checksFileWarning(files: string[]): string[] {
  const edited: string | null = checksFileIn(files);
  return edited === null
    ? []
    : [`edits ${edited}: a check is a command, a person reads what it says first`];
}
