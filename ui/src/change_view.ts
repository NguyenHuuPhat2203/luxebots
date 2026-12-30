// What the Changes pane reads and when it asks again: pure, no React and no DOM, so node checks it (tests/ui/change_view.test.ts).
import type { SlipMessage, ChangeBody, ChannelMessage } from "../../src/core/wire.ts";
import { Latest } from "./api.ts";
import type { DiffLine } from "./blocks.ts";

/** The open change of a chat, as `GET /api/changes` gives it. */
export type Change = NonNullable<ChangeBody["change"]>;

/** Whether `m` may have changed the open change of `chat`: its turn starts or ends, its slip comes or goes (an `ask` or a
 *  `decision` of kind `change`), or a tool wrote a file (the `diff` of an Edit or a Write result). */
export function touches(m: ChannelMessage, chat: string): boolean {
  if (m.channel !== chat) return false;
  switch (m.type) {
    case "turn":
      return true;
    case "ask":
      return m.kind === "change";
    case "decision":
      return m.kind === "change";
    case "trace":
      return m.kind === "diff";
    default:
      return false;
  }
}

/** The lines added and removed over every file of the change. */
export const totals = (files: Change["files"]) =>
  files.reduce((n, f) => ({ added: n.added + f.added, removed: n.removed + f.removed }), {
    added: 0,
    removed: 0,
  });

/** What a file's `+A -R` does not say, as a quiet word on its row and the sentence that explains it (its title): lines
 *  whose ending changed (CRLF to LF) count in neither number, and a file the human changed after the turn is left as it
 *  is by a Reject. Both the pane's rows and the change slip's (`ChangeData`, which has no `edited`) read it. */
export function fileNotes(f: {
  endings?: number;
  edited?: boolean;
}): { word: string; title: string }[] {
  const out: { word: string; title: string }[] = [];
  const lines = f.endings ?? 0;
  if (lines > 0)
    out.push({
      word: "line endings",
      title: `The line endings of ${lines} line${lines === 1 ? "" : "s"} changed`,
    });
  if (f.edited)
    out.push({
      word: "edited since",
      title: "You changed this file after the turn: a Reject leaves it as it is now",
    });
  return out;
}

/** The slip of the chat's change among the slips waiting, the one the row of the pane opens; undefined when it is not there
 *  (the change says it waits a moment before the slip reaches the page). */
export const changeSlip = (slips: readonly SlipMessage[], chat: string) =>
  slips.find((a) => a.kind === "change" && a.channel === chat);

/** A line of a diff with its number: `n` in the file as it is now, or as it was for a line taken away (`side` "old"); a
 *  hunk's head has none (0). */
export type Row = DiffLine & { side: "now" | "old"; n: number };

/** The lines of a diff numbered from their hunks' heads. */
export function numbered(lines: readonly DiffLine[]): Row[] {
  let [old, now] = [0, 0];
  return lines.map((l) => {
    if (l.k === "hunk") {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(l.t);
      [old, now] = [Number(m?.[1] ?? 0), Number(m?.[2] ?? 0)];
      return { ...l, side: "now", n: 0 };
    }
    if (l.k === "del") return { ...l, side: "old", n: old++ };
    if (l.k === "ctx") old++;
    return { ...l, side: "now", n: now++ };
  });
}

/** What the human wrote on one line of the change, not sent yet. `quote`: the line's own text, which finds it again when the
 *  file moved on; `at`: its place in the diff, removed lines counted; `gone`: the diff no longer has it. */
export type LineNote = {
  id: string;
  file: string;
  side: Row["side"];
  n: number;
  at: number;
  quote: string;
  text: string;
  gone?: boolean;
};

/** Where a line is, as one word: a file has one line of each. */
export const spotOf = (l: Pick<Row, "side" | "n">) => `${l.side}:${l.n}`;

/** The notes after `file`'s diff was read again: each stands on the line with its text, the nearest to where it was; one
 *  whose line is no more keeps its words and is `gone`.
 *  ponytail: a line that repeats (a lone brace) may be taken for its twin when lines moved; the message quotes the line */
export function follow(notes: readonly LineNote[], file: string, rows: readonly Row[]): LineNote[] {
  return notes.map((note) => {
    if (note.file !== file) return note;
    let best = -1;
    for (const [i, r] of rows.entries()) {
      if (r.n === 0 || r.side !== note.side || r.t.slice(1) !== note.quote) continue;
      if (best < 0 || Math.abs(r.n - note.n) < Math.abs(rows[best].n - note.n)) best = i;
    }
    return best < 0 ? { ...note, gone: true } : { ...note, n: rows[best].n, at: best, gone: false };
  });
}

/** The notes in the order the pane shows their lines: by file, then down the file. */
export function inOrder(notes: readonly LineNote[], files: readonly string[]): LineNote[] {
  const at = (n: LineNote) => (files.includes(n.file) ? files.indexOf(n.file) : files.length);
  return [...notes].sort((a, b) => at(a) - at(b) || a.at - b.at);
}

const QUOTE = 200; // a line longer than this is quoted in part

/** The notes as one message to the chat's developer: each with its file, its line and the line's own text. `on`: what lines
 *  they are. */
export function lineNotesText(notes: readonly LineNote[], on = "the lines of your change"): string {
  const said = notes.map((n, i) => {
    const line = n.side === "old" ? `the removed line ${n.n}` : `line ${n.n}`;
    const quote = n.quote.trim().slice(0, QUOTE);
    return [
      `${i + 1}. ${n.file}, ${line}`,
      ...(quote ? [`> ${quote}`] : []),
      ...n.text.trim().split("\n"),
    ].join("\n   ");
  });
  return `My notes on ${on}:\n\n${said.join("\n\n")}`;
}

/** The two asks a pane may make at most once in `COOLDOWN` ms: the first goes at once, the rest wait and go as one. */
export const COOLDOWN = 500;

/** One thing shown and kept current. `poke()` asks again, at most once every `ms` (a poke while one is cooling down waits and
 *  goes as a single ask when it ends), and a reply that comes after a newer ask was sent is dropped, as is any reply after
 *  `stop()`. `get` throws when the server did not answer: its message goes to `fail` and what is shown stays; the next
 *  reply that is shown goes to `put`, which is where a pane forgets the failure. */
export class Loader<T> {
  private readonly latest = new Latest();
  private cooling: ReturnType<typeof setTimeout> | undefined;
  private again = false;
  private done = false;
  private readonly get: () => Promise<T>;
  private readonly put: (value: T) => void;
  private readonly fail: (why: string) => void;
  private readonly ms: number;

  constructor(
    get: () => Promise<T>,
    put: (value: T) => void,
    fail: (why: string) => void,
    ms = COOLDOWN,
  ) {
    this.get = get;
    this.put = put;
    this.fail = fail;
    this.ms = ms;
  }

  poke(): void {
    if (this.done) return;
    if (this.cooling !== undefined) {
      this.again = true;
      return;
    }
    void this.ask();
    this.cooling = setTimeout(() => {
      this.cooling = undefined;
      if (this.again) {
        this.again = false;
        this.poke();
      }
    }, this.ms);
  }

  stop(): void {
    this.done = true;
    clearTimeout(this.cooling);
    this.cooling = undefined;
  }

  private async ask(): Promise<void> {
    const live = this.latest.start();
    let value: T;
    try {
      value = await this.get();
    } catch (e) {
      if (!this.done && live()) this.fail(e instanceof Error ? e.message : String(e));
      return;
    }
    if (!this.done && live()) this.put(value);
  }
}
