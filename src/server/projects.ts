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
import { BadRequest, decodedOrAsSent, PROJECT_HEADER, type Req } from "./http.ts";
import { buildProject, type Project, type Shared, STATE_DB } from "./project.ts";
import { listSlips } from "./slips.ts";

const isPathThatNamesItsFolderAnywhere = (folder: string): boolean =>
  path.isAbsolute(folder) && (process.platform !== "win32" || path.parse(folder).root.length > 1);

export function folderRefusal(dir: string): string | null {
  if (!isPathThatNamesItsFolderAnywhere(dir)) return `not a full path: ${dir}`;
  return isDir(dir) ? null : `not a directory: ${dir}`;
}

const REMOVED_MARKER: string = "removed";
const WORKSPACE_MARKER: string = "repo.txt";

function stateFolderNames(user: string): string[] {
  const dir: string = projectsOf(user);
  return existsSync(dir) ? readdirSync(dir) : [];
}

function listedWorkspaces(user: string): string[] {
  const dir: string = projectsOf(user);
  const listed: string[] = [];
  for (const name of stateFolderNames(user)) {
    const marker: string = path.join(dir, name, WORKSPACE_MARKER);
    if (isFile(marker) && !existsSync(path.join(dir, name, REMOVED_MARKER))) {
      listed.push(readFileSync(marker, "utf-8").trim());
    }
  }
  return listed;
}

function lastWorkedIn(user: string): string {
  const dir: string = projectsOf(user);
  let latest: { folder: string; modifiedMs: number } | null = null;
  for (const name of stateFolderNames(user)) {
    const stateFile: string = path.join(dir, name, STATE_DB);
    if (!isFile(stateFile)) continue;
    const modifiedMs: number = statSync(stateFile).mtimeMs;
    if (latest === null || modifiedMs > latest.modifiedMs) {
      latest = { folder: path.join(dir, name), modifiedMs };
    }
  }
  return latest ? readFileSync(path.join(latest.folder, WORKSPACE_MARKER), "utf-8").trim() : "";
}

export type AppContext = Omit<Shared, "editorKit" | "slots"> & {
  readonly projects: Projects;
  readonly app: boolean;
};

export class Projects {
  private readonly built = new Map<string, Project>();
  private readonly shownByUser = new Map<string, Project>();
  private readonly brain: Brain;
  private readonly shared: Shared;
  private readonly repo: string | null;
  private readonly resume = (): Promise<void> => this.resumeAll();

  constructor(brain: Brain, shared: Shared, repo: string | null) {
    this.brain = brain;
    this.shared = shared;
    this.repo = repo === null ? null : resolveReal(repo);
  }

  get remote(): boolean {
    return this.repo === null;
  }

  private static key(user: string, workspace: string): string {
    return `${user}\u0000${workspace}`;
  }

  projectOf(user: string, workspace: string | null): Project {
    const name: string = workspace ?? "";
    const folder: string = this.repo !== null && name === "" ? this.repo : name;
    const key: string = Projects.key(user, folder);
    let project: Project | undefined = this.built.get(key);
    if (project === undefined) {
      project = this.repo === null ? this.buildRemote(user, name) : this.buildLocal(folder);
      this.built.set(key, project);
    }
    return project;
  }

  private buildRemote(user: string, workspace: string): Project {
    const dir: string = userProjectDir(user, workspace);
    mkdirSync(path.join(dir, "cwd"), { recursive: true });
    const state = { dir, user, workspace };
    return buildProject(path.join(dir, "cwd"), this.brain, state, this.shared, this.resume);
  }

  private buildLocal(folder: string): Project {
    const project: Project = buildProject(folder, this.brain, null, this.shared, this.resume);
    rmSync(path.join(projectDir(folder), REMOVED_MARKER), { force: true });
    return project;
  }

  workspacesOf(user: string): string[] {
    const seen = new Set<string>();
    const prefix: string = Projects.key(user, "");
    for (const key of this.built.keys()) {
      if (key.startsWith(prefix)) seen.add(key.slice(prefix.length));
    }
    for (const workspace of listedWorkspaces(user)) seen.add(workspace);
    seen.delete("");
    return [...seen].sort();
  }

  shownTo(user: string): Project {
    if (this.remote && !this.shownByUser.has(user)) {
      this.shownByUser.set(user, this.projectOf(user, lastWorkedIn(user)));
    }
    return this.shownByUser.get(user) ?? this.projectOf(user, null);
  }

  forRequest(request: Req): Project {
    const sent: string = this.remote ? "" : request.header(PROJECT_HEADER);
    if (sent === "") return this.shownTo(request.user.name);
    const dir: string = decodedOrAsSent(sent);
    const why: string | null = folderRefusal(dir);
    if (why !== null) throw new BadRequest(why);
    return this.projectOf(request.user.name, resolveReal(dir));
  }

  showInWebUi(project: Project): void {
    const previous: Project = this.shownTo(project.user);
    if (project !== previous) {
      previous.channels.publish({ type: "project", channel: "", repo: this.label(project) });
      this.shownByUser.set(project.user, project);
    }
  }

  connectionsChanged(isAdmin: (user: string) => boolean): void {
    const message = { type: "connections", channel: "" } as const;
    if (!this.remote) {
      this.shownTo("").channels.publish(message);
      return;
    }
    for (const project of this.all()) {
      if (isAdmin(project.user)) project.channels.publish(message);
    }
  }

  label(project: Project): string {
    return this.remote ? project.workspace : project.repo;
  }

  list(user: string): ProjectRow[] {
    return this.workspacesOf(user)
      .filter((repo) => this.remote || isDir(repo))
      .map((repo) => {
        const project: Project | undefined = this.built.get(Projects.key(user, repo));
        const waiting: number = project === undefined ? 0 : listSlips(project).length;
        return { project: repo, waiting, removable: !this.remote && repo !== this.repo };
      });
  }

  remove(repo: string): string | null {
    const key: string = Projects.key("", repo);
    const project: Project | undefined = this.built.get(key);
    if (this.remote || repo === this.repo) return "this project cannot be taken off the list";
    if (project === undefined) return `unknown project: ${repo}`;
    if (!project.background.idle) {
      return "an agent is still at work in this project: stop it first";
    }
    if (listSlips(project).length > 0) {
      return "something waits for you in this project: answer it first";
    }
    if (this.shownTo("") === project) this.showInWebUi(this.projectOf("", null));
    writeFileSync(path.join(projectDir(repo), REMOVED_MARKER), "");
    this.built.delete(key);
    return null;
  }

  all(): Project[] {
    return [...this.built.values()];
  }

  async openKnown(): Promise<void> {
    if (this.remote) return;
    const builtFolders = new Set(this.all().map((project) => projectDir(project.repo)));
    for (const workspace of this.workspacesOf("")) {
      const stateFolder: string = projectDir(workspace);
      const isNeeded: boolean =
        isDir(workspace) || existsSync(path.join(stateFolder, "routines.json"));
      if (!builtFolders.has(stateFolder) && isNeeded) this.projectOf("", workspace);
    }
    await this.resumeAll();
  }

  async resumeAll(): Promise<void> {
    for (const project of this.all()) {
      try {
        project.changes.resume();
        await project.orch.resume();
      } catch (error) {
        await project.channels.notify("", `cut-off work was not picked up: ${errorText(error)}`);
      }
    }
  }

  async stop(): Promise<void> {
    await Promise.allSettled(this.all().map((project) => project.background.stop()));
  }
}
