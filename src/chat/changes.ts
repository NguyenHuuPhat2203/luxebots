/**
 * What a chat's developer left in the repo since a human last looked, kept as one change: the
 * files it wrote (an `Undo` of their own, so a Reject puts them back), what the repo's checks
 * said of them, what they cost. The change opens at the first file a turn writes and takes in
 * the turns after it until it is decided; when a turn ends the shared rule of the change gate
 * (`flow.selfPass`) lets it pass on its own (`auto`) or puts a `change` slip to a human, and the
 * developer never waits for it. Each change is a row of `changes` in the project's `events.db`,
 * so an open one is back after a restart. Writes made with Claude Code's own file tools and an
 * editor's file tools are seen as they happen (see `undo.ts`); what a shell command changes in
 * a git work tree is found by snapshots around it (`shadow.ts`, `shellWatch`), and what one changes in
 * an analysis's data by the copies of `originals.ts` (`original`); a file outside the repo, or any other
 * one `.gitignore` leaves out, is not put back.
 */
import { rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ShellWatch } from "../core/domain.ts";
import { type CheckResult, checksFileIn, selfPass, signals } from "../core/flow.ts";
import { slugOf } from "../core/home.ts";
import type {
  ChangeBody,
  ChangeData,
  ChangeDiffBody,
  CopyView,
  SlipMessage,
} from "../core/wire.ts";
import * as checks from "../repo/checks.ts";
import { type ShadowWindow, ShellChangeWatcher } from "../repo/shadow.ts";
import { endingLines, endingsText, Undo } from "../repo/undo.ts";
import { errorText, isDir, unixNow } from "../std/compat.ts";
import { changeSlip } from "./change_slip.ts";

/** Where the slips of a change go: `Humans` is one. */
export interface Slips {
  slip(chat: string, kind: "change", key: string, text: string, data: ChangeData): void;
  settle(chat: string, kind: "change", key: string, approved: boolean | null): void;
  notify(chat: string, text: string): Promise<void>;
}

/** Where a human's answer to a change is told, for what the project remembers of it: `Memory.harness` is one. */
export interface ChangeMemory {
  chatAnswered(
    chat: string,
    change: number,
    approved: boolean,
    reason: string,
    files: readonly string[],
  ): void;
}

/** The folder each chat works in, when it is not the repo's: `Copies` is one. */
export interface Places {
  where(chat: string): string;
  view(chat: string): CopyView | null;
}

/** What of a chat's change is data it must leave as it is (`Originals`, for an analysis). */
export interface DataFiles {
  among(chat: string, files: string[]): string[];
  /** these files were put back as they were */
  back(files: string[]): void;
}

export type ChangeState = "open" | "approved" | "rejected" | "auto";

/** One run of the repo's checks on a change; a result's output is its last 300 characters. */
export interface Round {
  at: number;
  results: CheckResult[];
}

/** A change as it is kept: `by` is who closed it (a human, or the checks), null while open. */
export interface ChatChange {
  id: number;
  chat: string;
  state: ChangeState;
  by: "human" | "checks" | null;
  /** why it was sent back, or why it passed on its own */
  reason: string;
  /** unix s */
  openedAt: number;
  closedAt: number | null;
  files: { file: string; removed: number; added: number; endings?: number }[];
  held: string[];
  hints: string[];
  rounds: Round[];
  costUsd: number;
  /** the turns that wrote into it */
  turns: number;
}

/** What answering a change's slip did: the note to say, and the turn a Reject asks the developer for. */
export interface ChangeOutcome {
  note: string;
  redo?: string;
}

const TAIL = 300;
/** The longest diff the Changes pane is sent, in lines; a longer one is cut and says so. */
export const MAX_DIFF = 2000;
/** The key of the change `id` in its chat's channel. */
export const changeKey = (id: number): string => `change:${id}`;

/** The change a chat has open: what is not in its row. */
interface Entry {
  rec: ChatChange;
  undo: Undo;
  /** its slip is up (an open change with no slip is one whose turn is still going) */
  asked: boolean;
  /** its slip was put to the surfaces since this process began (a reloaded change waits for `resume`) */
  raised: boolean;
  /** how the last turn ended, for the slip */
  ended: string;
  /** what the kept files held when the checks last ran (null: they have not, or a restart came since) */
  checkedAt: string | null;
  /** the undo has been sealed since the last write (false: a restart must seal it) */
  sealed: boolean;
}

interface Row {
  id: number;
  chat: string;
  state: ChangeState;
  closed_by: "human" | "checks" | null;
  reason: string;
  opened_at: number;
  closed_at: number | null;
  files: string;
  held: string;
  hints: string;
  rounds: string;
  cost_usd: number;
  turns: number;
}

export class Changes {
  private readonly db: DatabaseSync;
  private readonly dir: string;
  private readonly cwd: string;
  private readonly host: Slips;
  private readonly memory: ChangeMemory | null;
  private readonly places: Places | null;
  private readonly data: DataFiles | null;
  /** chat -> the change it has open */
  private readonly open = new Map<string, Entry>();
  /** chat -> the developer turns running in it (a turn may start another inside itself), whether this one wrote, what the change held before its first write, and whether it waits for a human whatever the repo says (someone but the owner asked) */
  private readonly live = new Map<
    string,
    { depth: number; wrote: boolean; from: string; held: boolean }
  >();
  /** folder -> the watch of the shell commands that run in it */
  private readonly shadows = new Map<string, ShellChangeWatcher>();
  /** shell command id -> its window, while it is watched (`from`: what the change held before the turn's first write, when this command is a turn's first) */
  private readonly shells = new Map<
    string,
    {
      chat: string;
      win: ShadowWindow;
      background: boolean;
      from: string | undefined;
      /** the files a file tool kept while this window was open */
      fresh: Set<string>;
    }
  >();
  /** a window closed since the shadow's objects were last looked at */
  private grew = false;
  /** chat -> the last thing said of a shell command that could not be watched: said once */
  private readonly told = new Map<string, string>();

  /** chat, its change's files -> what other jobs' work says of them, for its slip (see `noting`) */
  private others: (chat: string, files: string[]) => string[] = () => [];

  /**
   * `file`: the project's `events.db`; `dir`: the project's state folder (the kept files go in
   * `undo/` under it); `cwd`: the repo. The changes still open are loaded, their slips up.
   * `memory`: told each human answer (null: none is). `places`: the chats that work in a copy of
   * the repo (null: none does). `data`: which of a change's files are data (null: none is told apart).
   */
  constructor(
    file: string,
    dir: string,
    cwd: string,
    host: Slips,
    memory: ChangeMemory | null = null,
    places: Places | null = null,
    data: DataFiles | null = null,
  ) {
    this.dir = dir;
    this.cwd = cwd;
    this.host = host;
    this.memory = memory;
    this.places = places;
    this.data = data;
    this.db = new DatabaseSync(file);
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS changes (" +
        " id INTEGER PRIMARY KEY AUTOINCREMENT, chat TEXT NOT NULL, state TEXT NOT NULL," +
        " closed_by TEXT, reason TEXT NOT NULL DEFAULT '', opened_at INTEGER NOT NULL," +
        " closed_at INTEGER, files TEXT NOT NULL DEFAULT '[]', held TEXT NOT NULL DEFAULT '[]'," +
        " hints TEXT NOT NULL DEFAULT '[]', rounds TEXT NOT NULL DEFAULT '[]'," +
        " cost_usd REAL NOT NULL DEFAULT 0, turns INTEGER NOT NULL DEFAULT 0," +
        " sealed INTEGER NOT NULL DEFAULT 1)",
    );
    const columns = this.db.prepare("PRAGMA table_info(changes)").all() as { name: string }[];
    if (!columns.some((c) => c.name === "sealed")) {
      this.db.exec("ALTER TABLE changes ADD COLUMN sealed INTEGER NOT NULL DEFAULT 1");
    }
    const sealed = new Map(
      (
        this.db.prepare("SELECT id, sealed FROM changes WHERE state = 'open'").all() as {
          id: number;
          sealed: number;
        }[]
      ).map((r) => [Number(r.id), Number(r.sealed) === 1]),
    );
    for (const rec of this.read("WHERE state = 'open' ORDER BY id")) {
      const e: Entry = {
        rec,
        undo: this.undoOf(rec),
        asked: true, // its turn is gone with the restart: nothing is still writing into it
        raised: false,
        ended: "",
        checkedAt: null, // no round is known to cover what the files hold now
        sealed: sealed.get(rec.id) ?? true,
      };
      this.open.set(rec.chat, e);
      // the server died mid-turn: nothing sealed or described this change, as `end` would have
      if (!isDir(this.where(rec.chat))) {
        this.forget(e); // its copy is gone, and the change with it
        continue;
      }
      if (!e.sealed) this.seal(e);
      if (this.describe(e, checks.loadOrNone(this.where(rec.chat))) === 0) this.forget(e);
    }
  }

  /** The folder `chat` works in. */
  private where(chat: string): string {
    return this.places?.where(chat) ?? this.cwd;
  }

  /** Where the watch of the folder `cwd` keeps its snapshots: the repo's own, or a copy's. */
  private shadowDir(cwd: string): string {
    return path.join(this.dir, cwd === this.cwd ? "shadow" : `shadow-${path.basename(cwd)}`);
  }

  private shadowOf(chat: string): ShellChangeWatcher {
    const cwd = this.where(chat);
    let shadow = this.shadows.get(cwd);
    if (shadow === undefined) {
      shadow = new ShellChangeWatcher(this.shadowDir(cwd), cwd);
      this.shadows.set(cwd, shadow);
    }
    return shadow;
  }

  /** Every change, oldest first, closed ones too. */
  all(): ChatChange[] {
    return this.read("ORDER BY id");
  }

  /** The slips waiting: the open changes whose turn is over. */
  slips(): SlipMessage[] {
    return [...this.open.values()].filter((e) => e.asked).map((e) => this.askOf(e));
  }

  /** Where a change's slip learns what other jobs say of its files (the conductor: another tree changes them too). */
  noting(others: (chat: string, files: string[]) => string[]): void {
    this.others = others;
  }

  /** The key of the slip `chat` has up for its change, or null. */
  asking(chat: string): string | null {
    const e = this.open.get(chat);
    return e?.asked ? changeKey(e.rec.id) : null;
  }

  /** The files `chat`'s open change has changed so far (repo-relative), none when no change is open. */
  files(chat: string): string[] {
    return this.open.get(chat)?.undo.changed() ?? [];
  }

  /**
   * Each open change with the files it keeps (relative to `cwd`): what no other job may write
   * until a human has decided it, since a Reject puts them back (see `Conductor`).
   */
  held(): { chat: string; id: number; cwd: string; files: string[] }[] {
    return [...this.open.values()].map((e) => ({
      chat: e.rec.chat,
      id: e.rec.id,
      cwd: this.where(e.rec.chat),
      files: e.undo.files(),
    }));
  }

  /**
   * The change `chat` has open as the Changes pane shows it, read from the files as they are
   * now: while the turn still writes into it, too. Null when none is open or none of its
   * files differs from before yet. `checks`: the last round, which may be older than the files.
   */
  view(chat: string): ChangeBody["change"] {
    const e = this.open.get(chat);
    if (e === undefined) return null;
    const m = this.measure(e, checks.loadOrNone(this.where(chat)));
    if (m.files.length === 0) return null;
    const last = e.rec.rounds.at(-1)?.results ?? [];
    // a file the human changed after the turn is one a Reject leaves as it is: known once the turn has sealed the undo, and
    // only while no turn runs (a later turn's shell command changes files that stay sealed until its window is released)
    const edited = e.sealed && !this.live.has(chat) ? e.undo.edited() : [];
    return {
      id: e.rec.id,
      waiting: e.asked,
      ...m,
      files: m.files.map((f) => ({
        ...f,
        endings: f.endings ?? 0,
        edited: edited.includes(f.file),
      })),
      checks: last.map((c) => ({ name: c.name, ok: c.ok })),
    };
  }

  /**
   * One file of `chat`'s open change as unified diff text, from before the change to now: what
   * a Reject would put back. Null when the chat has no open change or `file` is not one of its
   * files (the name is only ever compared with that list, never joined to the repo).
   */
  diff(chat: string, file: string): ChangeDiffBody | null {
    const e = this.open.get(chat);
    if (e === undefined || !e.undo.changed().includes(file)) return null;
    const p = e.undo.patch(file);
    if (p === null) return null;
    const truncated = p.lines.length > MAX_DIFF;
    return {
      file,
      diff: (truncated ? p.lines.slice(0, MAX_DIFF) : p.lines).join("\n"),
      binary: p.binary,
      truncated,
      endings: endingsText(p.endings),
    };
  }

  /** A developer turn of `chat` begins: its change, if one was waiting, is being added to. `held`: it never passes on its own. */
  begin(chat: string, held = false): void {
    const l = this.live.get(chat);
    if (l !== undefined) {
      l.depth += 1;
      l.held ||= held;
      return;
    }
    this.live.set(chat, { depth: 1, wrote: false, from: "", held });
    const e = this.open.get(chat);
    if (e?.asked) {
      e.asked = false;
      this.host.settle(chat, "change", changeKey(e.rec.id), null); // a new slip follows when the turn ends
    }
  }

  /** The developer is about to write `file` (the brain's `before_write`): the first write opens the change. */
  keep(chat: string, file: string): void {
    const added = this.take(chat, [{ file }]);
    for (const s of this.shells.values()) {
      if (s.chat === chat) for (const rel of added) s.fresh.add(rel);
    }
  }

  /** A command of `chat`'s developer changed the data file `file`, which held `before`: it enters the change. -> where that content is kept; null: it is not (the file is outside the folder). */
  original(chat: string, file: string, before: Buffer): string | null {
    const from = this.open.get(chat)?.undo.stamp() ?? "";
    this.take(chat, [{ file, before }], from);
    return this.open.get(chat)?.undo.kept(file) ?? null;
  }

  /**
   * One file of `chat`'s open change goes back as it was before it; the rest stays, and a change with nothing left is
   * dropped with its slip. "none": it is no file of the change; "edited": the human changed it after the turn.
   */
  putBack(chat: string, file: string): "done" | "none" | "edited" {
    const e = this.open.get(chat);
    if (e === undefined || !e.undo.changed().includes(file)) return "none";
    const working = this.live.has(chat);
    if (e.sealed && !working && e.undo.edited().includes(file)) return "edited";
    e.undo.putBack(file);
    this.data?.back([file]);
    if (working) return "done"; // its turn's end says what is left
    if (this.describe(e, checks.loadOrNone(this.where(chat))) > 0) this.again(chat);
    else {
      this.host.settle(chat, "change", changeKey(e.rec.id), null);
      this.forget(e);
    }
    return "done";
  }

  /**
   * Files the developer's turn wrote enter the change, each as it was before (`before`, for a
   * file a shell command changed already; not given: as it is now; `replace`: instead of what
   * it was kept as). `from`: what the change held before the turn's first write, when the caller
   * took it before the write happened. Returns the files kept for the first time.
   */
  private take(
    chat: string,
    files: readonly { file: string; before?: Buffer | null; replace?: boolean }[],
    from?: string,
  ): string[] {
    const e = this.open.get(chat) ?? this.opened(chat);
    const added = files.flatMap((f) => e.undo.keep(f.file, f.before, f.replace) ?? []);
    if (e.sealed) {
      e.sealed = false; // written since the undo was sealed: a restart must seal it
      this.db.prepare("UPDATE changes SET sealed = 0 WHERE id = ?").run(e.rec.id);
    }
    const l = this.live.get(chat);
    if (l !== undefined && !l.wrote) {
      l.wrote = true;
      l.from = from ?? e.undo.stamp(); // what the change held before this turn's first write
      e.rec.turns += 1; // taken back in `end` when no write took effect (saved now: a restart mid-turn keeps it)
      this.save(e.rec);
    }
    return added;
  }

  /**
   * The shell commands of `chat`'s developer: `before` snapshots the repo, `after` snapshots it
   * again and keeps each file that differs as it was before the command, so a Reject puts it
   * back. A command run in the background goes on after its call returns: its window stays
   * open until the turn ends (`end`). A repo git cannot watch (no git, not a work tree) keeps
   * nothing; a snapshot that fails is said in the chat and the command runs on.
   */
  shellWatch(chat: string): ShellWatch {
    return {
      before: (id, background) =>
        this.guarded(chat, async () => {
          const l = this.live.get(chat);
          const from =
            l !== undefined && !l.wrote ? (this.open.get(chat)?.undo.stamp() ?? "") : undefined;
          const win = await this.shadowOf(chat).open(chat);
          if (win === null) return;
          if (!this.live.has(chat)) {
            await win.close(); // the turn ended while it opened: its change has been put to a human already
            return;
          }
          this.shells.set(id, { chat, win, background, from, fresh: new Set() });
        }),
      after: (id, over = false) =>
        this.guarded(chat, async () => {
          if (over || this.shells.get(id)?.background === false) await this.release(id);
        }),
    };
  }

  /** The id of a shell command of `chat` whose window is open, or undefined. */
  private windowOf(chat: string): string | undefined {
    for (const [id, s] of this.shells) if (s.chat === chat) return id;
    return undefined;
  }

  /** The window of shell command `id` closes: what changed is kept. */
  private async release(id: string): Promise<void> {
    const s = this.shells.get(id);
    if (s === undefined) return;
    this.shells.delete(id);
    this.grew = true;
    const files = await s.win.close();
    // A file a file tool kept after this window opened was kept as the command left it: what
    // the window saw is what it was before both.
    if (files.length > 0) {
      this.take(
        s.chat,
        files.map((f) => ({ ...f, replace: s.fresh.has(f.file) })),
        s.from,
      );
    }
  }

  /** `fn` of a shell command's watch: a failure is said once, never thrown into the developer's call. */
  private async guarded(chat: string, fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (e) {
      const why = `shell changes not kept: ${errorText(e)}`;
      if (why !== this.told.get(chat)) await this.host.notify(chat, why);
      this.told.set(chat, why);
    }
  }

  /** A run of the developer cost `usd`. */
  cost(chat: string, usd: number): void {
    const e = this.open.get(chat);
    if (e === undefined) return;
    e.rec.costUsd += usd;
    this.save(e.rec);
  }

  /** The repo's checks ran on what the developer left. */
  checked(chat: string, results: readonly CheckResult[]): void {
    const e = this.open.get(chat);
    if (e === undefined) return;
    const tail = (c: CheckResult): CheckResult => ({ ...c, output: c.output.slice(-TAIL) });
    e.rec.rounds.push({ at: unixNow(), results: results.map(tail) });
    e.checkedAt = e.undo.stamp();
    this.save(e.rec);
  }

  /**
   * The developer's turn of `chat` is over (`ended`: how). When it was the last one running
   * and left a change: the rule of the change gate decides, and the change passes on its own
   * or its slip goes up. A change that holds no file the repo has is dropped.
   */
  async end(chat: string, ended: "done" | "stopped" | "failed"): Promise<void> {
    await this.finish(chat, ended);
    if (this.grew && this.shells.size === 0) {
      this.grew = false; // the objects of the shadow may have grown: a look now that the windows are closed
      await this.guarded(chat, async () => {
        for (const shadow of this.shadows.values()) await shadow.settle();
      });
    }
  }

  private async finish(chat: string, ended: "done" | "stopped" | "failed"): Promise<void> {
    const l = this.live.get(chat);
    if (l === undefined) return;
    l.depth -= 1;
    if (l.depth > 0) return;
    // Every window of the chat closes (a background command, a call that never came back, a
    // `before` that was still opening and finished while the others closed), and the turn is
    // over with no await after the last look: nothing can open one that outlives it.
    for (let id = this.windowOf(chat); id !== undefined; id = this.windowOf(chat)) {
      const open = id;
      await this.guarded(chat, () => this.release(open));
    }
    if (l.depth > 0) return; // a turn began meanwhile: its end is the one to finish
    this.live.delete(chat);
    const e = this.open.get(chat);
    if (e === undefined) return;
    if (l.wrote && e.undo.stamp() === l.from) e.rec.turns -= 1; // every write of the turn was denied or failed
    if (!e.sealed) this.seal(e); // a turn that wrote nothing must not take a hand edit for the turn's own
    const declared = checks.loadOrNone(this.where(chat));
    if (this.describe(e, declared) === 0) {
      this.forget(e);
      return;
    }
    const rec = e.rec;
    const verdict = selfPass({
      changed: true,
      results: this.fresh(e) ?? [],
      auto: (declared?.autoApproveChange ?? false) && !l.held,
      keepsGate: true, // a chat has no flow that could keep none
      held: rec.held,
    });
    if (verdict.pass) {
      e.undo.drop();
      this.close(e, "auto", "checks", verdict.why);
      await this.host.notify(chat, `change #${rec.id}: ${verdict.why}; kept on its own`);
      return;
    }
    e.ended = ended === "done" ? "" : `the turn ${ended} before it was over`;
    e.asked = true;
    e.raised = true;
    this.save(rec);
    this.raise(e);
  }

  /**
   * Put up the slips of the changes loaded at start. The surfaces connect after the project is
   * built, so this is called when they can hear (once per change: a second call does nothing).
   */
  resume(): void {
    for (const e of this.open.values()) {
      if (e.asked && !e.raised) {
        e.raised = true;
        this.raise(e);
      }
    }
  }

  /** The slip `chat` has up is put up again, with what is known of its copy now. */
  again(chat: string): void {
    const e = this.open.get(chat);
    if (e?.asked) this.raise(e);
  }

  /** The copy `chat` works in is about to be removed: its open change is closed with it, its slip withdrawn, no file put back. */
  discard(chat: string): void {
    const e = this.open.get(chat);
    if (e !== undefined) {
      e.undo.drop();
      this.close(e, "rejected", "human", "its copy was discarded");
      if (e.asked) this.host.settle(chat, "change", changeKey(e.rec.id), null);
    }
    const cwd = this.where(chat);
    if (cwd === this.cwd) return;
    this.shadows.delete(cwd);
    rmSync(this.shadowDir(cwd), { recursive: true, force: true });
  }

  private raise(e: Entry): void {
    const slip = this.slipOf(e);
    this.host.slip(e.rec.chat, "change", changeKey(e.rec.id), slip.text, slip.data);
  }

  /** The undo is sealed: it knows what each file looks like after the turn that wrote it. */
  private seal(e: Entry): void {
    e.undo.seal();
    e.sealed = true;
    this.db.prepare("UPDATE changes SET sealed = 1 WHERE id = ?").run(e.rec.id);
  }

  /**
   * What the change holds now, from the kept files and the repo's declarations: its files with
   * their lines, what keeps it for a human, what is worth knowing.
   */
  private measure(
    e: Entry,
    declared: checks.Checks | null,
  ): Pick<ChatChange, "files" | "held" | "hints"> {
    const files = e.undo.changed();
    if (files.length === 0) return { files: [], held: [], hints: [] };
    const diffs = new Map(e.undo.diffs().map((d) => [d.file, d]));
    const seen = signals([...diffs.values()]);
    const edited = checksFileIn(files);
    const data = this.data?.among(e.rec.chat, files) ?? [];
    return {
      files: files.map((file) => {
        const d = diffs.get(file);
        const endings = d ? endingLines(d.endings) : 0;
        return {
          file,
          removed: d?.removed.length ?? 0,
          added: d?.added.length ?? 0,
          ...(endings > 0 ? { endings } : {}),
        };
      }),
      held: [
        ...(data.length > 0 ? [`changes data that was there before: ${data.join(", ")}`] : []),
        ...(declared?.holdRules.held(files) ?? []),
        ...seen.held,
        ...(edited !== null
          ? [`edits ${edited}: a check is a command, a person reads what it says first`]
          : []),
      ],
      hints: [...seen.hints, ...this.others(e.rec.chat, files)],
    };
  }

  /** The change `e` holds what `measure` says, saved. Returns the number of files. */
  private describe(e: Entry, declared: checks.Checks | null): number {
    const m = this.measure(e, declared);
    if (m.files.length === 0) return 0;
    Object.assign(e.rec, m);
    this.save(e.rec);
    return m.files.length;
  }

  /**
   * A human's answer to the change `key` of `chat`: Approve keeps it; Reject puts its files
   * back and says what the developer is asked to do again (`redo`). Null: that slip is not up
   * (answered already, or its change is being added to).
   */
  answer(chat: string, key: string, approved: boolean, reason: string): ChangeOutcome | null {
    const e = this.open.get(chat);
    if (e === undefined || !e.asked || key !== changeKey(e.rec.id)) return null;
    const id = e.rec.id;
    this.memory?.chatAnswered(
      chat,
      id,
      approved,
      reason.trim(),
      e.rec.files.map((f) => f.file),
    );
    if (approved) {
      e.undo.drop();
      this.close(e, "approved", "human", reason);
      this.host.settle(chat, "change", key, true);
      return { note: `change #${id} approved` };
    }
    const { put, left } = e.undo.restore();
    this.data?.back(put);
    this.close(e, "rejected", "human", reason);
    this.host.settle(chat, "change", key, false);
    const why = reason.trim();
    const said = why === "" ? "" : `: ${why}`;
    const back = put.length > 0 ? `; put back: ${put.join(", ")}` : "";
    const kept = left.length > 0 ? `; changed since, left as they are: ${left.join(", ")}` : "";
    const redo =
      `The human sent your change back${why === "" ? " without saying why" : `: ${why}`}.` +
      ` The files were put back as they were before it: ${put.join(", ") || "none"}.` +
      (left.length > 0
        ? ` These changed after your last run, so they were left as they are: ${left.join(", ")}.`
        : "") +
      " Do it again as they asked.";
    return { note: `change #${id} rejected${said}${back}${kept}`, redo };
  }

  /** The slip's words and data for the open change `e`. */
  private slipOf(e: Entry): { text: string; data: ChangeData } {
    return changeSlip(e.rec, {
      stale: e.rec.rounds.length > 0 && this.fresh(e) === null,
      ended: e.ended,
      copy: this.places?.view(e.rec.chat) ?? null,
    });
  }

  private askOf(e: Entry): SlipMessage {
    const { text, data } = this.slipOf(e);
    return {
      type: "ask",
      kind: "change",
      key: changeKey(e.rec.id),
      channel: e.rec.chat,
      gate: null,
      taskId: null,
      text,
      data,
    };
  }

  /** The last round's results when it ran after the developer's last write; null: none, or stale. */
  private fresh(e: Entry): CheckResult[] | null {
    const last = e.rec.rounds.at(-1);
    return last !== undefined && e.checkedAt === e.undo.stamp() ? last.results : null;
  }

  private opened(chat: string): Entry {
    const at = unixNow();
    const r = this.db
      .prepare("INSERT INTO changes(chat, state, opened_at) VALUES (?, 'open', ?)")
      .run(chat, at);
    const rec: ChatChange = {
      id: Number(r.lastInsertRowid),
      chat,
      state: "open",
      by: null,
      reason: "",
      openedAt: at,
      closedAt: null,
      files: [],
      held: [],
      hints: [],
      rounds: [],
      costUsd: 0,
      turns: 0,
    };
    const e: Entry = {
      rec,
      undo: this.undoOf(rec),
      asked: false,
      raised: true,
      ended: "",
      checkedAt: null,
      sealed: true, // `keep` unseals it with the first write
    };
    this.open.set(chat, e);
    return e;
  }

  private undoOf(rec: ChatChange): Undo {
    const folder = path.join(this.dir, "undo", `chat-${slugOf(rec.chat) || "web"}`, String(rec.id));
    return new Undo(folder, this.where(rec.chat));
  }

  private close(
    e: Entry,
    state: "approved" | "rejected" | "auto",
    by: "human" | "checks",
    reason: string,
  ): void {
    e.rec.state = state;
    e.rec.by = by;
    e.rec.reason = reason;
    e.rec.closedAt = unixNow();
    this.open.delete(e.rec.chat);
    this.save(e.rec);
  }

  /** A change that wrote nothing in the repo is no change. */
  private forget(e: Entry): void {
    e.undo.drop();
    this.open.delete(e.rec.chat);
    this.db.prepare("DELETE FROM changes WHERE id = ?").run(e.rec.id);
  }

  private save(c: ChatChange): void {
    this.db
      .prepare(
        "UPDATE changes SET state = ?, closed_by = ?, reason = ?, closed_at = ?, files = ?," +
          " held = ?, hints = ?, rounds = ?, cost_usd = ?, turns = ? WHERE id = ?",
      )
      .run(
        c.state,
        c.by,
        c.reason,
        c.closedAt,
        JSON.stringify(c.files),
        JSON.stringify(c.held),
        JSON.stringify(c.hints),
        JSON.stringify(c.rounds),
        c.costUsd,
        c.turns,
        c.id,
      );
  }

  private read(where: string): ChatChange[] {
    const rows = this.db.prepare(`SELECT * FROM changes ${where}`).all() as unknown as Row[];
    return rows.map((r) => ({
      id: Number(r.id),
      chat: r.chat,
      state: r.state,
      by: r.closed_by,
      reason: r.reason,
      openedAt: Number(r.opened_at),
      closedAt: r.closed_at === null ? null : Number(r.closed_at),
      files: JSON.parse(r.files),
      held: JSON.parse(r.held),
      hints: JSON.parse(r.hints),
      rounds: JSON.parse(r.rounds),
      costUsd: Number(r.cost_usd),
      turns: Number(r.turns),
    }));
  }
}
