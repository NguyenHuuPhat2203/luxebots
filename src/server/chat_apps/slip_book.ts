import type { SlipMessage } from "../../core/wire.ts";
import { resolveReal } from "../../std/compat.ts";
import type { Project } from "../project.ts";
import { chatOf, listSlips } from "../slips.ts";
import type { Account, BotFile, SavedSlip } from "./bot_file.ts";
import { dropOldest } from "./bounded.ts";

export interface HeldSlip {
  readonly project: Project;
  readonly chat: string;
  readonly ask: SlipMessage;
}

const MAX_ANSWERED = 200;

const repoKeys = new WeakMap<Project, string>();

export function repoKeyOf(project: Project): string {
  const known: string | undefined = repoKeys.get(project);
  if (known !== undefined) return known;
  const key: string = project.workspace || resolveReal(project.repo);
  repoKeys.set(project, key);
  return key;
}

function matches(saved: SavedSlip, ask: SlipMessage, project: Project): boolean {
  return (
    ask.channel === saved.ask.channel &&
    ask.key === saved.ask.key &&
    ask.text === saved.ask.text &&
    chatOf(project, ask.channel) === saved.chat
  );
}

interface SlipHub {
  projects(): Iterable<Project>;
  currentProject(user?: string): Project;
  serverUser?: (name: string) => Account | null;
}

type SlipStore = Pick<
  BotFile<string | number>,
  "slips" | "slip" | "saveSlip" | "dropSlip" | "clearSlips"
>;

export type Verdict = "live" | "answered" | "unknown";

export class SlipBook {
  private readonly waiting = new Map<string, HeldSlip>();
  private readonly answeredKeys = new Set<string>();
  private readonly store: SlipStore;
  private readonly hub: SlipHub;
  private readonly gone: (key: string) => void;

  constructor(store: SlipStore, hub: SlipHub, gone: (key: string) => void) {
    this.store = store;
    this.hub = hub;
    this.gone = gone;
  }

  get answered(): number {
    return this.answeredKeys.size;
  }

  hold(key: string, slip: HeldSlip): void {
    this.waiting.set(key, slip);
  }

  save(key: string, posted: SavedSlip["posted"]): void {
    const held: HeldSlip | undefined = this.waiting.get(key);
    if (held === undefined) return;
    const { project, chat, ask } = held;
    this.store.saveSlip({
      key,
      repo: repoKeyOf(project),
      user: project.user,
      chat,
      ask,
      ...(posted ? { posted } : {}),
    });
  }

  peek(key: string): HeldSlip | undefined {
    if (!this.waiting.has(key)) this.restore(key);
    return this.waiting.get(key);
  }

  take(key: string): HeldSlip | undefined {
    const held: HeldSlip | undefined = this.peek(key);
    if (held !== undefined) {
      this.waiting.delete(key);
      this.markAnswered(key);
    }
    return held;
  }

  markAnswered(key: string): void {
    this.store.dropSlip(key);
    this.gone(key);
    this.answeredKeys.add(key);
    dropOldest(this.answeredKeys, MAX_ANSWERED);
  }

  verdictOf(key: string): Verdict {
    if (this.waiting.has(key)) return "live";
    if (this.answeredKeys.has(key)) return "answered";
    return this.restore(key);
  }

  forget(): void {
    this.answeredKeys.clear();
    this.store.clearSlips();
  }

  rebind(project: Project, waiting: readonly SlipMessage[]): Set<SlipMessage> {
    const rebound = new Set<SlipMessage>();
    const repo: string = repoKeyOf(project);
    for (const saved of [...this.store.slips]) {
      if (saved.user !== project.user || saved.repo !== repo) continue;
      const match: SlipMessage | undefined = waiting.find((ask) => matches(saved, ask, project));
      if (match !== undefined) {
        this.waiting.set(saved.key, { project, chat: saved.chat, ask: match });
        rebound.add(match);
      } else {
        this.markAnswered(saved.key);
      }
    }
    return rebound;
  }

  decided(project: Project, channel: string, key: string): void {
    const isSame = (ask: SlipMessage): boolean => ask.channel === channel && ask.key === key;
    for (const [button, held] of this.waiting) {
      if (held.project === project && isSame(held.ask)) {
        this.waiting.delete(button);
        this.markAnswered(button);
      }
    }
    const repo: string = repoKeyOf(project);
    for (const saved of [...this.store.slips]) {
      if (saved.user === project.user && saved.repo === repo && isSame(saved.ask)) {
        this.markAnswered(saved.key);
      }
    }
  }

  private restore(key: string): Verdict {
    const saved: SavedSlip | undefined = this.store.slip(key);
    if (saved === undefined) return "unknown";
    if (
      this.hub.serverUser !== undefined &&
      (!saved.user || this.hub.serverUser(saved.user) === null)
    ) {
      this.markAnswered(key);
      return "answered";
    }
    const project: Project | undefined = this.projectOf(saved);
    if (project === undefined) return "unknown";
    const live: SlipMessage | undefined = listSlips(project).find((ask) =>
      matches(saved, ask, project),
    );
    if (live === undefined) {
      this.markAnswered(key);
      return "answered";
    }
    this.waiting.set(key, { project, chat: saved.chat, ask: live });
    return "live";
  }

  private projectOf(saved: SavedSlip): Project | undefined {
    const isOwner = (project: Project): boolean =>
      project.user === saved.user && repoKeyOf(project) === saved.repo;
    for (const project of this.hub.projects()) {
      if (isOwner(project)) return project;
    }
    const current: Project = this.hub.currentProject(saved.user || undefined);
    return isOwner(current) ? current : undefined;
  }
}
