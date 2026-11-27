// What the Changes pane reads and when it asks again: pure, no React and no DOM, so node checks it (tests/web/changes.test.ts).
import type { SlipMsg, ChangeBody, ChannelMsg } from "../../src/core/wire.ts";

/** The open change of a chat, as `GET /api/changes` gives it. */
export type Change = NonNullable<ChangeBody["change"]>;

/** Whether `m` may have changed the open change of `chat`: its turn starts or ends, its slip comes or goes (an `ask` or a
 *  `decision` of kind `change`), or a tool wrote a file (the `diff` of an Edit or a Write result). */
export function touches(m: ChannelMsg, chat: string): boolean {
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

/** How a check's result reads: `tests passed`, `lint failed`, `build did not run` (`ok` null: it could not be run). */
export const checkText = (c: Change["checks"][number]) =>
  `${c.name} ${c.ok === null ? "did not run" : c.ok ? "passed" : "failed"}`;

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
export const changeSlip = (slips: readonly SlipMsg[], chat: string) =>
  slips.find((a) => a.kind === "change" && a.channel === chat);

/** The two asks a pane may make at most once in `COOLDOWN` ms: the first goes at once, the rest wait and go as one. */
export const COOLDOWN = 500;

/** One thing shown and kept current. `poke()` asks again, at most once every `ms` (a poke while one is cooling down waits and
 *  goes as a single ask when it ends), and a reply that comes after a newer ask was sent is dropped, as is any reply after
 *  `stop()`. `get` throws when the server did not answer: its message goes to `fail` and what is shown stays; the next
 *  reply that is shown goes to `put`, which is where a pane forgets the failure. */
export class Loader<T> {
  private sent = 0;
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
    const n = ++this.sent;
    let value: T;
    try {
      value = await this.get();
    } catch (e) {
      if (!this.done && n === this.sent) this.fail(e instanceof Error ? e.message : String(e));
      return;
    }
    if (!this.done && n === this.sent) this.put(value);
  }
}
