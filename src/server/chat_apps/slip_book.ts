/** The slips a chat app has sent with buttons: which are still waiting, which were answered, and which survive a restart (`BotFile`). */
import type { SlipMessage } from "../../core/wire.ts";
import { resolveReal } from "../../std/compat.ts";
import type { Project } from "../project.ts";
import { chatOf, listSlips } from "../slips.ts";
import type { Account, BotFile, SavedSlip } from "./bot_file.ts";

/** A slip sent with buttons: its project, the chat it went to, and the slip as the project holds it. */
type Held = [Project, string, SlipMessage];

/** Answered keys kept, so a late press is not taken for a restart's. */
const MAX_ANSWERED = 200;

/** The key identifying a project on disk (workspace on a company server, real repo path on a personal install). */
const repoKey = (p: Project): string => p.workspace || resolveReal(p.repo);

/** Whether the saved slip is the slip `ask` of project `p` as it waits now, in the chat it was sent to. */
function matches(saved: SavedSlip, ask: SlipMessage, p: Project): boolean {
  return (
    ask.channel === saved.ask.channel &&
    ask.key === saved.ask.key &&
    ask.text === saved.ask.text &&
    chatOf(p, ask.channel) === saved.chat
  );
}

/** What a `SlipBook` needs of the hub: the projects, and (company server only) the user lookup. */
interface SlipHub {
  projects(): Iterable<Project>;
  current(user?: string): Project;
  user?: (name: string) => Account | null;
}

/** What a press on a slip's key finds: it waits (`live`), was answered or gone in this run (`answered`), or was never seen (`unknown`: the app restarted). */
type Verdict = "live" | "answered" | "unknown";

export class SlipBook {
  // ponytail: in memory, a slip from before a restart answers "use /approve" unless it was saved
  private readonly open = new Map<string, Held>();
  private readonly taken = new Set<string>(); // slip keys answered or gone: the last `MAX_ANSWERED`
  private readonly file: Pick<
    BotFile<string | number>,
    "slips" | "slip" | "saveSlip" | "dropSlip" | "clearSlips"
  >;
  private readonly hub: SlipHub;
  private readonly gone: (key: string) => void;

  /** `gone(key)`: called whenever a key stops waiting, so a transport can drop what it kept for it. */
  constructor(file: SlipBook["file"], hub: SlipHub, gone: (key: string) => void) {
    this.file = file;
    this.hub = hub;
    this.gone = gone;
  }

  /** How many answered keys are remembered. */
  get answered(): number {
    return this.taken.size;
  }

  /** The slip `ask`, sent to `chat` as `key`. */
  hold(key: string, p: Project, chat: string, ask: SlipMessage): void {
    this.open.set(key, [p, chat, ask]);
  }

  /** Persists a held slip once it is sent (`posted`: where the transport put it), so its buttons work after a restart. */
  save(key: string, posted: SavedSlip["posted"]): void {
    const held = this.open.get(key);
    if (held === undefined) return;
    const [p, chat, ask] = held;
    this.file.saveSlip({
      key,
      repo: repoKey(p),
      user: p.user,
      chat,
      ask,
      ...(posted ? { posted } : {}),
    });
  }

  /**
   * The slip a button belongs to, left in place: Discord's Reject reads it to open its modal,
   * and only the modal's submit `take`s it, so a closed modal leaves the buttons working.
   */
  peek(key: string): Held | undefined {
    if (!this.open.has(key)) this.restore(key);
    return this.open.get(key);
  }

  /** The slip a button answers (once: it is forgotten and its key remembered), or undefined after a restart. */
  take(key: string): Held | undefined {
    const held = this.peek(key);
    if (held !== undefined) {
      this.open.delete(key);
      this.markAnswered(key);
    }
    return held;
  }

  /** The slip `key` is answered or gone (answered elsewhere, withdrawn). */
  markAnswered(key: string): void {
    this.file.dropSlip(key);
    this.gone(key);
    this.taken.add(key);
    if (this.taken.size > MAX_ANSWERED)
      this.taken.delete(this.taken.values().next().value as string);
  }

  /** What a press on the slip `key` finds. */
  press(key: string): Verdict {
    if (this.open.has(key)) return "live";
    if (this.taken.has(key)) return "answered";
    return this.restore(key);
  }

  /** The slips are forgotten (another bot's): so are the keys of the answered ones. */
  forget(): void {
    this.taken.clear();
    this.file.clearSlips();
  }

  /**
   * What waits in `p` now, matched with the slips saved before a restart: a saved slip still
   * waiting is held again (its message was posted already, so it is not sent twice), one that is
   * gone is marked answered. Returns the waiting slips that were rebound.
   */
  rebind(p: Project, waiting: readonly SlipMessage[]): Set<SlipMessage> {
    const rebound = new Set<SlipMessage>();
    const repo = repoKey(p);
    for (const saved of [...this.file.slips]) {
      if (saved.user !== p.user || saved.repo !== repo) continue;
      const match = waiting.find((a) => matches(saved, a, p));
      if (match !== undefined) {
        this.open.set(saved.key, [p, saved.chat, match]);
        rebound.add(match);
      } else {
        this.markAnswered(saved.key);
      }
    }
    return rebound;
  }

  /** The slip `key` of `channel` in `p` is over (decided elsewhere, or withdrawn): every copy of it is marked answered, so no old button answers what the project may put up again under that key. */
  decided(p: Project, channel: string, key: string): void {
    const same = (a: SlipMessage) => a.channel === channel && a.key === key;
    for (const [button, [q, , a]] of [...this.open]) {
      if (q === p && same(a)) {
        this.open.delete(button);
        this.markAnswered(button);
      }
    }
    const repo = repoKey(p);
    for (const saved of [...this.file.slips]) {
      if (saved.user === p.user && saved.repo === repo && same(saved.ask)) {
        this.markAnswered(saved.key);
      }
    }
  }

  /** Rebinds a persisted slip if it is still waiting in its project. */
  private restore(key: string): Verdict {
    const saved = this.file.slip(key);
    if (saved === undefined) return "unknown";
    if (this.hub.user !== undefined && (!saved.user || this.hub.user(saved.user) === null)) {
      this.markAnswered(key);
      return "answered";
    }
    let p: Project | undefined;
    for (const candidate of this.hub.projects()) {
      if (candidate.user === saved.user && repoKey(candidate) === saved.repo) {
        p = candidate;
        break;
      }
    }
    if (p === undefined) {
      const cur = this.hub.current(saved.user || undefined);
      if (cur.user === saved.user && repoKey(cur) === saved.repo) p = cur;
    }
    if (p === undefined) return "unknown";
    const project = p;
    const live = listSlips(project).find((a) => matches(saved, a, project));
    if (live === undefined) {
      this.markAnswered(key);
      return "answered";
    }
    this.open.set(key, [project, saved.chat, live]);
    return "live";
  }
}
