import { errorText } from "../std/compat.ts";
import type { Analyses } from "./analyses.ts";
import type { Changes } from "./changes.ts";
import type { Changed, DataTurn, Originals } from "./originals.ts";
import type { Steering } from "./steering.ts";

const UNCOPIED_NAMED: number = 5;

const changedDataPrompt = (file: string, kept: string | null): string =>
  [
    `[luxebots] ${file} changed while your command ran, and it was there before this work: raw data stays as it is.`,
    "These are the app's words, not the human's.",
    `The human has been told${kept === null ? "" : ' and can put it back with "Put this file back" in Changes; do not put it back yourself'}.`,
    "Take it that your command did it. Find the write: read the script and the modules and libraries it calls.",
    "Do not run it again as it is; make what you wrote write to a new file.",
    kept === null
      ? "There is no copy of it from before: say so."
      : `Its content from before is in ${kept}, a file without an extension that only a command can open, not Read` +
        " (in Python: io.BytesIO(open(path, 'rb').read())). Only read it, and use it until the human has put the file back.",
    "Say in the first lines of your answer what happened and what the whole file lost: rows, columns and, in a workbook, sheets.",
  ].join(" ");

const changedDataNote = (file: string, kept: string | null): string =>
  `the data file ${file} changed while a command of the agent ran.` +
  (kept === null
    ? " There is no copy of it from before."
    : ' It is kept as it was before: open Changes, pick the file and press "Put this file back".');

export interface DataGuardDependencies {
  readonly analyses: Pick<Analyses, "has"> | null;
  readonly originals: Pick<Originals, "begin"> | null;
  readonly changes: Pick<Changes, "files" | "original"> | null;
  readonly notify: (chat: string, text: string) => Promise<void>;
  readonly steering: Pick<Steering, "noteOrOwe">;
}

export interface GuardedData {
  ready(): Promise<void>;
  before(id: string): Promise<void>;
  after(id: string, options: { ended: boolean }): Promise<void>;
  end(): Promise<void>;
}

export class DataGuard {
  private readonly dependencies: DataGuardDependencies;

  constructor(dependencies: DataGuardDependencies) {
    this.dependencies = dependencies;
  }

  guard(chat: string): GuardedData | null {
    const { analyses, originals, changes } = this.dependencies;
    if (!analyses?.has(chat) || changes === null || originals === null) return null;
    const started = this.copyOriginals(chat, originals);
    type Look = (turn: DataTurn, changed: Changed) => Promise<void>;
    const report = async (look: Look): Promise<void> => {
      const turn = await started;
      if (turn) await this.reportChanged(chat, changes, (changed) => look(turn, changed));
    };
    return {
      ready: async (): Promise<void> => {
        await started;
      },
      before: (id: string): Promise<void> => report((turn: DataTurn) => turn.before(id)),
      after: (id: string, { ended }: { ended: boolean }): Promise<void> =>
        report((turn: DataTurn, changed: Changed) => turn.after(id, ended, changed)),
      end: (): Promise<void> => report((turn: DataTurn, changed: Changed) => turn.end(changed)),
    };
  }

  private async copyOriginals(
    chat: string,
    originals: Pick<Originals, "begin">,
  ): Promise<DataTurn | null> {
    const { notify } = this.dependencies;
    try {
      const turn = await originals.begin();
      if (turn.uncopied.length > 0) {
        const hidden = turn.uncopied.length - UNCOPIED_NAMED;
        const more = hidden > 0 ? ` and ${hidden} more` : "";
        await notify(
          chat,
          `no copy is kept of ${turn.uncopied.slice(0, UNCOPIED_NAMED).join(", ")}${more} (too large, or in use):` +
            " a script that writes over one cannot be undone here. Keep a copy yourself.",
        );
      }
      return turn;
    } catch (error) {
      await notify(chat, `the data files are not kept in this turn: ${errorText(error)}`);
      return null;
    }
  }

  private async reportChanged(
    chat: string,
    changes: Pick<Changes, "files" | "original">,
    look: (changed: Changed) => Promise<void>,
  ): Promise<void> {
    const { notify, steering } = this.dependencies;
    const found: { file: string; kept: string | null }[] = [];
    let inChange: Set<string> | null = null;
    try {
      await look((file, before) => {
        inChange ??= new Set<string>(changes.files(chat));
        if (inChange.has(file)) return;
        const kept = before === null ? null : changes.original(chat, file, before);
        found.push({ file, kept });
      });
    } catch (error) {
      await notify(chat, `the data files could not be looked at: ${errorText(error)}`);
    }
    for (const { file, kept } of found) {
      steering.noteOrOwe(chat, changedDataPrompt(file, kept));
      await notify(chat, changedDataNote(file, kept));
    }
  }
}
