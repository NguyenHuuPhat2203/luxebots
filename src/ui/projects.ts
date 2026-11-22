/** The projects of one process: which are built, which one each user's web UI shows, and the commands they run. */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { abortable, isAbort } from "../aio.ts";
import type { Brain } from "../brain.ts";
import { errorText, isDir, isFile } from "../compat.ts";
import type { Toolkit } from "../domain.ts";
import { projectDir, projectsOf, userProjectDir } from "../home.ts";
import { Commands } from "./commands.ts";
import { buildProject, type Project, type Shared } from "./project.ts";

/** What the routes read of the process: the registry and the objects every project shares. */
export type Server = Omit<Shared, "editorKit"> & { readonly projects: Projects };

export class Projects {
  /** `${user}\0${workspace}` -> project */
  private readonly built = new Map<string, Project>();
  /** user -> what their web UI shows (their last editor turn's) */
  private readonly active = new Map<string, Project>();
  private readonly brain: Brain;
  private readonly shared: Shared;
  /** a personal install's default project (`workspaces/`); null: a company server */
  private readonly repo: string | null;

  /**
   * A personal install has one default project at `repo`, the one for a request that names no
   * workspace. A company server (`repo` null): a project is one (user, workspace their editor
   * names) with none of its files on this disk.
   */
  constructor(brain: Brain, shared: Shared, repo: string | null) {
    this.brain = brain;
    this.shared = shared;
    this.repo = repo;
  }

  get remote(): boolean {
    return this.repo === null;
  }

  /** The project of `user` for the workspace `ws` (null: none named), built the first time. */
  for(user: string, ws: string | null): Project {
    const name = ws ?? "";
    const at = this.repo !== null && name === "" ? this.repo : name;
    const key = `${user}\u0000${at}`;
    let p = this.built.get(key);
    if (p === undefined) {
      if (this.repo === null) {
        const dir = userProjectDir(user, name);
        mkdirSync(path.join(dir, "cwd"), { recursive: true });
        const state = { dir, user, workspace: name };
        p = buildProject(path.join(dir, "cwd"), this.brain, state, this.shared);
      } else {
        p = buildProject(at, this.brain, null, this.shared);
      }
      this.built.set(key, p);
    }
    return p;
  }

  /** Every workspace of `user` with state under the home, plus the ones built this run. */
  known(user: string): string[] {
    const seen = new Set<string>();
    for (const k of this.built.keys()) {
      if (k.startsWith(`${user}\u0000`)) seen.add(k.slice(user.length + 1));
    }
    const dir = projectsOf(user);
    for (const name of existsSync(dir) ? readdirSync(dir) : []) {
      const marker = path.join(dir, name, "repo.txt");
      if (isFile(marker)) seen.add(readFileSync(marker, "utf-8").trim());
    }
    seen.delete("");
    return [...seen].sort();
  }

  /**
   * The project `user`'s web UI shows: their last editor turn's, the one they picked,
   * or (company server, first visit this run) the workspace they last worked in.
   */
  current(user: string): Project {
    if (this.remote && !this.active.has(user)) {
      const dir = projectsOf(user);
      let last: string | null = null;
      let mtime = -1;
      for (const name of existsSync(dir) ? readdirSync(dir) : []) {
        const f = path.join(dir, name, "events.db");
        if (isFile(f) && statSync(f).mtimeMs > mtime) {
          mtime = statSync(f).mtimeMs;
          last = path.join(dir, name);
        }
      }
      const ws = last ? readFileSync(path.join(last, "repo.txt"), "utf-8").trim() : "";
      this.active.set(user, this.for(user, ws));
    }
    return this.active.get(user) ?? this.for(user, null);
  }

  /** Point its user's web UI (/api/*, /api/stream) at one project; the browser reloads. */
  use(p: Project): void {
    const old = this.current(p.user);
    if (p !== old) {
      old.channel.push({ type: "project", feature_id: "", repo: this.label(p) });
      this.active.set(p.user, p);
    }
  }

  /** What the web UI names a project by: its folder, or on a company server the workspace. */
  label(p: Project): string {
    return this.remote ? p.workspace : p.repo;
  }

  /** Every project built so far. */
  all(): Project[] {
    return [...this.built.values()];
  }

  /**
   * Personal install, at the start: builds every known project that is still on disk (or
   * has routines), then picks up the work the last run was stopped in the middle of.
   */
  async openKnown(): Promise<void> {
    if (this.remote) return;
    const built = new Set(this.all().map((p) => projectDir(p.repo)));
    for (const ws of this.known("")) {
      const state = projectDir(ws);
      if (!built.has(state) && (isDir(ws) || existsSync(path.join(state, "routines.json")))) {
        this.for("", ws);
      }
    }
    for (const p of this.all()) {
      try {
        await p.orch.resume();
      } catch (e) {
        // one project's log must not stop the server
        await p.channel.notify("", `cut-off work was not picked up: ${errorText(e)}`);
      }
    }
  }

  /**
   * The commands of `p`, made for one call. `wait`: only the editor asks for it. A turn a
   * command asks of the developer is part of the command (the editor's response stays open
   * for it), else it runs on after the command returns; the command's replies name the
   * editor's commands, not the web UI's buttons. `signal` stops a command that waits.
   */
  commands(
    p: Project,
    wait = false,
    signal?: AbortSignal,
    say?: (text: string) => Promise<void>,
  ): Commands {
    const develop = async (chat: string, text: string, kit: Toolkit | null): Promise<void> => {
      const turn = p.lobby.develop(text, { chat, kit });
      if (wait) {
        try {
          await abortable(turn.promise, signal);
        } catch (e) {
          if (isAbort(e)) turn.abort();
          throw e;
        }
      }
    };
    return new Commands(
      this.shared.auth,
      p.settings,
      p.roster,
      p.memory,
      p.context,
      p.orch,
      (chat, text) => (say ? say(text) : p.channel.notify(chat, text)),
      (fid) => p.channel.push({ type: "reset", feature_id: fid }),
      {
        inbox: this.shared.inbox,
        routines: p.routines,
        steer: p.steer,
        develop,
        log: p.log,
        repo: this.remote ? null : p.repo, // a company server's memory is on its disk
        editor: wait,
        chats: this.shared.apps,
      },
    );
  }
}
