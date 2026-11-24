// What the Changes pane reads and when it asks again: pure, no React and no DOM, so node checks it (tests/web_changes.test.ts).
import type { ChangeBody, ChannelMsg } from "../../src/wire.ts";

/** The open change of a chat, as `GET /api/changes` gives it. */
export type Change = NonNullable<ChangeBody["change"]>;

/** Whether `m` may have changed the open change of `chat`: its turn starts or ends, its slip comes or goes (an `ask` or a
 *  `decision` of kind `change`), or a tool wrote a file (the `diff` of an Edit or a Write result). */
export function touches(m: ChannelMsg, chat: string): boolean {
  if (m.feature_id !== chat) return false;
  switch (m.type) {
    case "turn":
      return true;
    case "ask":
      return m.kind === "change";
    case "decision":
      return m.gate === "change";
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

/** The two asks a pane may make at most once in `COOLDOWN` ms: the first goes at once, the rest wait and go as one. */
export const COOLDOWN = 500;

/** One thing shown and kept current. `poke()` asks again, at most once every `ms` (a poke while one is cooling down waits and
 *  goes as a single ask when it ends), and a reply that comes after a newer ask was sent is dropped, as is any reply after
 *  `stop()`. `get` gives undefined when the server did not answer: what is shown stays. */
export class Loader<T> {
  private sent = 0;
  private cooling: ReturnType<typeof setTimeout> | undefined;
  private again = false;
  private done = false;
  private readonly get: () => Promise<T | undefined>;
  private readonly put: (value: T) => void;
  private readonly ms: number;

  constructor(get: () => Promise<T | undefined>, put: (value: T) => void, ms = COOLDOWN) {
    this.get = get;
    this.put = put;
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
    const value = await this.get();
    if (!this.done && n === this.sent && value !== undefined) this.put(value);
  }
}
