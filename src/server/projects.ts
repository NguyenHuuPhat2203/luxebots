/** The projects of one process: which are built, which one each user's web UI shows. */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { Brain } from "../brains/brain.ts";
import { projectDir, projectsOf, userProjectDir } from "../core/home.ts";
import type { ProjectRow } from "../core/wire.ts";
import { errorText, isDir, isFile, resolveReal } from "../std/compat.ts";
import { BadRequest, PROJECT_HEADER, type Req } from "./http.ts";
import { buildProject, type Project, type Shared } from "./project.ts";
import { listSlips } from "./slips.ts";

/** A path that names its folder whatever the server's own is: on Windows with its drive (`\x` is on the server's). */
const isFull = (p: string): boolean =>
  path.isAbsolute(p) && (process.platform !== "win32" || path.parse(p).root.length > 1);

/** Why `dir` is no folder a personal install can work in (a full path of a directory), or null. */
export function folderRefusal(dir: string): string | null {
  if (!isFull(dir)) return `not a full path: ${dir}`;
  return isDir(dir) ? null : `not a directory: ${dir}`;
}

/** In the state folder of a project its human took off the list, until it is worked in again. */
const REMOVED = "removed";

/** What the routes read of the process: the registry and the objects every project shares. */
export type Server = Omit<Shared, "editorKit" | "slots"> & {
  readonly projects: Projects;
  /** the desktop app runs this server: a page in a browser is a chat channel */
  readonly app: boolean;
};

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
   * workspace; it is kept by its real path, like every other way to name a folder (the shell
   * spells it as typed, the picker as the file system does). A company server (`repo` null):
   * a project is one (user, workspace their editor names) with none of its files on this disk.
   */
  constructor(brain: Brain, shared: Shared, repo: string | null) {
    this.brain = brain;
    this.shared = shared;
    this.repo = repo === null ? null : resolveReal(repo);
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
    const resume = () => this.resumeAll();
    if (p === undefined) {
      if (this.repo === null) {
        const dir = userProjectDir(user, name);
        mkdirSync(path.join(dir, "cwd"), { recursive: true });
        const state = { dir, user, workspace: name };
        p = buildProject(path.join(dir, "cwd"), this.brain, state, this.shared, resume);
      } else {
        p = buildProject(at, this.brain, null, this.shared, resume);
        rmSync(path.join(projectDir(at), REMOVED), { force: true }); // worked in: back on the list
      }
      this.built.set(key, p);
    }
    return p;
  }

  /** Every workspace of `user` with state under the home but those taken off the list, plus the ones built this run. */
  known(user: string): string[] {
    const seen = new Set<string>();
    for (const k of this.built.keys()) {
      if (k.startsWith(`${user}\u0000`)) seen.add(k.slice(user.length + 1));
    }
    const dir = projectsOf(user);
    for (const name of existsSync(dir) ? readdirSync(dir) : []) {
      const marker = path.join(dir, name, "repo.txt");
      if (isFile(marker) && !existsSync(path.join(dir, name, REMOVED)))
        seen.add(readFileSync(marker, "utf-8").trim());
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

  /**
   * The project a request works on. A personal install lets a request name its folder
   * (`REPO_HEADER`; a terminal chat does): that folder's project, built the first time, and what
   * the web UI shows does not change. Without it, or on a company server (which ignores it),
   * the project the user's web UI shows. A folder that is none is a `BadRequest`.
   */
  of(req: Req): Project {
    const sent = this.remote ? "" : req.header(PROJECT_HEADER);
    if (sent === "") return this.current(req.user.name);
    let dir = sent;
    try {
      dir = decodeURIComponent(sent);
    } catch {} // a path with a bare `%`: as sent
    const why = folderRefusal(dir);
    if (why !== null) throw new BadRequest(why);
    return this.for(req.user.name, resolveReal(dir));
  }

  /** Point its user's web UI (/api/*, /api/stream) at one project; a page that is open shows it by itself. */
  use(p: Project): void {
    const old = this.current(p.user);
    if (p !== old) {
      old.channels.push({ type: "project", channel: "", repo: this.label(p) });
      this.active.set(p.user, p);
    }
  }

  /** A chat app's connections changed: the web UI of whoever sees them reloads them (the admins' on a company server, else the owner's). */
  connectionsChanged(isAdmin: (user: string) => boolean): void {
    const msg = { type: "connections", channel: "" } as const;
    if (!this.remote) {
      this.current("").channels.push(msg);
      return;
    }
    for (const p of this.all()) {
      if (isAdmin(p.user)) p.channels.push(msg);
    }
  }

  /** What the web UI names a project by: its folder, or on a company server the workspace. */
  label(p: Project): string {
    return this.remote ? p.workspace : p.repo;
  }

  /** What the web UI lists for `user`: every project they can switch to whose folder is still there, and how many slips wait in it (none in one not built yet). */
  list(user: string): ProjectRow[] {
    return this.known(user)
      .filter((repo) => this.remote || isDir(repo))
      .map((repo) => {
        const p = this.built.get(`${user}\u0000${repo}`);
        const waiting = p === undefined ? 0 : listSlips(p).length;
        return { repo, waiting, removable: !this.remote && repo !== this.repo };
      });
  }

  /**
   * Personal install: takes the project at `repo` off the list -> why it cannot be, or null. Its folder and its state
   * stay; nothing of it runs (its routines too) until someone works in that folder again.
   */
  remove(repo: string): string | null {
    const key = `\u0000${repo}`;
    const p = this.built.get(key);
    if (this.remote || repo === this.repo) return "this project cannot be taken off the list";
    if (p === undefined) return `unknown project: ${repo}`;
    if (!p.background.idle) return "an agent is still at work in this project: stop it first";
    if (listSlips(p).length > 0) return "something waits for you in this project: answer it first";
    if (this.current("") === p) this.use(this.for("", null));
    writeFileSync(path.join(projectDir(repo), REMOVED), "");
    this.built.delete(key);
    return null;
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
    await this.resumeAll();
  }

  /**
   * Pick up the cut-off work of every built project; at the start, and when `/settings flows on`
   * turns the flow back on (`resume` does nothing while it is off).
   */
  async resumeAll(): Promise<void> {
    for (const p of this.all()) {
      try {
        p.changes.resume(); // the changes left open at the last stop: their slips, for the surfaces now listening
        await p.orch.resume();
      } catch (e) {
        // one project's log must not stop the server
        await p.channels.notify("", `cut-off work was not picked up: ${errorText(e)}`);
      }
    }
  }

  /**
   * The app stops: every built project's turns and runs are aborted and waited for, so none
   * goes on writing after its owner has left. What they leave is cut-off work, which the next
   * start picks up (`resumeAll`).
   */
  async stop(): Promise<void> {
    await Promise.allSettled(this.all().map((p) => p.background.stop()));
  }
}
