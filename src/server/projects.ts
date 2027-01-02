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
import { homeDir, projectDir, projectsOf, userProjectDir } from "../core/home.ts";
import type { ProjectRow } from "../core/wire.ts";
import { inFlight } from "../orchestrator/state.ts";
import { errorText } from "../std/errors.ts";
import { isDir, isFile, resolveReal } from "../std/files.ts";
import { BadRequest, isReadMethod, PROJECT_HEADER, projectNamedBy, type Req } from "./http.ts";
import { buildProject, type Project, type Shared, STATE_DB } from "./project.ts";
import { listSlips } from "./slips.ts";

const isPathThatNamesItsFolderAnywhere = (folder: string): boolean =>
  path.isAbsolute(folder) && (process.platform !== "win32" || path.parse(folder).root.length > 1);

const TASK_COPY_IN_HOME: RegExp = /^(?:users\/[^/]+\/)?projects\/[^/]+\/worktrees\/[^/]+(?:\/|$)/i;

function identityOf(location: string): string | null {
  const found = statSync(location, { bigint: true, throwIfNoEntry: false });
  return found === undefined ? null : `${found.dev}:${found.ino}`;
}

function pathBelow(folder: string, location: string): string | null {
  const wanted: string | null = identityOf(folder);
  if (wanted === null) return null;
  const below: string[] = [];
  for (let current = resolveReal(location); ; current = path.dirname(current)) {
    if (identityOf(current) === wanted) return below.join("/");
    if (path.dirname(current) === current) return null;
    below.unshift(path.basename(current));
  }
}

interface HomeVerdict {
  readonly identity: string;
  readonly isPrivate: boolean;
}

const MAX_HOME_VERDICTS: number = 2_000;
const NOT_THERE: string = "not there";
const homeVerdicts: Map<string, HomeVerdict> = new Map();

function judgedPrivateToHome(home: string, location: string): boolean {
  const inHome: string | null = pathBelow(home, location);
  return inHome !== null && !TASK_COPY_IN_HOME.test(inHome);
}

export function isPrivateToHome(location: string): boolean {
  const home: string = homeDir();
  const identity: string = identityOf(location) ?? NOT_THERE;
  const asked: string = `${home}\n${location}`;
  const known: HomeVerdict | undefined = homeVerdicts.get(asked);
  if (known?.identity === identity) return known.isPrivate;
  const isPrivate: boolean = judgedPrivateToHome(home, location);
  if (homeVerdicts.size >= MAX_HOME_VERDICTS) homeVerdicts.clear();
  homeVerdicts.set(asked, { identity, isPrivate });
  return isPrivate;
}

function isListedBesideHome(folder: string): boolean {
  try {
    return !isPrivateToHome(folder);
  } catch {
    return true;
  }
}

export function outsideHome(root: string, files: string[]): string[] {
  const home: string | null = pathBelow(root, homeDir());
  if (home === null || home === "") return files;
  const fold = (file: string): string => (process.platform === "win32" ? file.toLowerCase() : file);
  const prefix: string = fold(`${home}/`);
  return files.filter((file) => !fold(file).startsWith(prefix));
}

const HOME_IS_NO_PROJECT = (dir: string): string =>
  `luxebots keeps its keys and state there, it is no project: ${dir}`;

export function folderRefusal(dir: string): string | null {
  if (!isPathThatNamesItsFolderAnywhere(dir)) return `not a full path: ${dir}`;
  if (!isDir(dir)) return `not a directory: ${dir}`;
  return isPrivateToHome(dir) ? HOME_IS_NO_PROJECT(dir) : null;
}

const NO_PROJECT_NAMED: string =
  "the request names no project: reload the page, or send the x-luxebots-repo header";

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
      if (!this.remote && folder !== this.repo && isPrivateToHome(folder)) {
        throw new BadRequest(HOME_IS_NO_PROJECT(folder));
      }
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
    const open: string[] = [...seen].sort();
    return this.remote ? open : open.filter(isListedBesideHome);
  }

  shownTo(user: string): Project {
    if (this.remote && !this.shownByUser.has(user)) {
      this.shownByUser.set(user, this.projectOf(user, lastWorkedIn(user)));
    }
    return this.shownByUser.get(user) ?? this.projectOf(user, null);
  }

  forRequest(request: Req): Project {
    const user: string = request.user.name;
    const named: string = projectNamedBy(request);
    if (this.remote) return this.workspaceOrShown(user, named);
    if (named === "") {
      if (!isReadMethod(request.method)) throw new BadRequest(NO_PROJECT_NAMED);
      return this.shownTo(user);
    }
    if (request.header(PROJECT_HEADER) === "" && !this.isOpen(user, named)) {
      throw new BadRequest(`the query names only an open project: ${named}`);
    }
    const why: string | null = folderRefusal(named);
    if (why !== null) throw new BadRequest(why);
    return this.projectOf(user, resolveReal(named));
  }

  private isOpen(user: string, named: string): boolean {
    return (
      named === this.repo ||
      this.built.has(Projects.key(user, named)) ||
      this.workspacesOf(user).includes(named)
    );
  }

  private workspaceOrShown(user: string, named: string): Project {
    const isOwnWorkspace: boolean = named !== "" && this.isOpen(user, named);
    return isOwnWorkspace ? this.projectOf(user, named) : this.shownTo(user);
  }

  builtFor(request: Req): Project | undefined {
    return this.built.get(Projects.key(request.user.name, projectNamedBy(request)));
  }

  private announceSwitch(leftBehind: Project, project: Project): void {
    leftBehind.channels.publish({ type: "project", channel: "", repo: this.label(project) });
  }

  showInWebUi(project: Project, askedFrom?: Project): void {
    const previous: Project = this.shownTo(project.user);
    for (const leftBehind of new Set([previous, askedFrom ?? previous])) {
      if (leftBehind !== project) this.announceSwitch(leftBehind, project);
    }
    this.shownByUser.set(project.user, project);
  }

  connectionsChanged(isAdmin: (user: string) => boolean): void {
    const message = { type: "connections", channel: "" } as const;
    for (const project of this.builtProjects()) {
      if (!this.remote || isAdmin(project.user)) project.channels.publish(message);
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
        const runningFeatures: number = project?.orch.flowsOn
          ? project.orch
              .featureIds()
              .filter((featureId) => inFlight(project.orch.feature(featureId)).length > 0).length
          : 0;
        const running: number =
          project === undefined ? 0 : project.lobby.activeCount() + runningFeatures;
        return { project: repo, waiting, running, removable: !this.remote && repo !== this.repo };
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
    const startProject: Project = this.projectOf("", null);
    if (this.shownTo("") === project) this.showInWebUi(startProject);
    else this.announceSwitch(project, startProject);
    writeFileSync(path.join(projectDir(repo), REMOVED_MARKER), "");
    this.built.delete(key);
    return null;
  }

  builtProjects(): Project[] {
    return [...this.built.values()];
  }

  async openKnown(): Promise<void> {
    if (this.remote) return;
    const builtFolders = new Set(this.builtProjects().map((project) => projectDir(project.repo)));
    for (const workspace of this.workspacesOf("")) {
      const stateFolder: string = projectDir(workspace);
      const isNeeded: boolean =
        isDir(workspace) || existsSync(path.join(stateFolder, "routines.json"));
      if (!builtFolders.has(stateFolder) && isNeeded) this.projectOf("", workspace);
    }
    await this.resumeAll();
  }

  async resumeAll(): Promise<void> {
    for (const project of this.builtProjects()) {
      try {
        project.changes.resume();
        await project.orch.resume();
      } catch (error) {
        await project.channels.notify("", `cut-off work was not picked up: ${errorText(error)}`);
      }
    }
  }

  async stop(): Promise<void> {
    await Promise.allSettled(this.builtProjects().map((project) => project.background.stop()));
  }
}
