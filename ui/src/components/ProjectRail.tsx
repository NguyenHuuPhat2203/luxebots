import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { ProjectRow } from "../../../src/core/wire.ts";
import { request, post } from "../api.ts";
import { desktop } from "../desktop.ts";
import { repoName } from "../dock.ts";
import { initials, tints } from "../project_tile.ts";
import { useDismiss, usePoll } from "../shared.tsx";
import type { Me } from "../types.ts";
import Icon from "./Icon.tsx";
import Mark from "./LogoMark.tsx";

/** How often the rail asks how many slips wait in the other projects, in ms: the stream only speaks of the open one. */
const POLL_MS = 5000;

/** The left column: a new task, then each project (its square and its name) with how many slips wait in it, the open one
 *  over its tasks (`children`), and "Add a project" where the page `adds` them. `small`: the column folded to the squares.
 *  Picking a project points the page at it: the server says so on the stream, and the page shows that one. The cross on a
 *  row takes the project off the list and leaves its folder and tasks alone. `waiting` is the open project's own count, live. */
export default function ProjectRail(p: {
  me: Me | null;
  waiting: number;
  fresh: boolean; // a new task is on screen
  onNew: () => void;
  small: boolean;
  adds: boolean;
  /** shows the open project's branches and history, or puts them away; null: this page has none */
  onGit: (() => void) | null;
  /** they are on screen */
  git: boolean;
  children: ReactNode;
}) {
  const [rows, setRows] = useState<ProjectRow[]>([]);
  const [refused, setRefused] = useState(""); // why the server kept the project
  const load = useCallback(async () => {
    const r = await request<ProjectRow[]>("/api/projects");
    if (r.ok) setRows(r.body);
  }, []);
  useEffect(() => void load(), [load]);
  usePoll(load, POLL_MS);
  const here = p.me?.repo ?? "";
  const pick = async (repo: string) => {
    const r = await post("/api/project", { repo });
    setRefused(r.ok ? "" : r.error);
    return r.ok;
  };
  const remove = async (repo: string) => {
    const sure = `Take ${repoName(repo)} off the list? Its folder and its tasks stay as they are: add the folder again and they are back. Until then its routines do not run.`;
    if (!confirm(sure)) return;
    const r = await post("/api/projects/remove", { repo });
    setRefused(r.ok ? "" : r.error);
    void load();
  };
  const shown =
    rows.some((r) => r.repo === here) || !here
      ? rows
      : [{ repo: here, waiting: 0, removable: false }, ...rows];
  const colours = tints(shown.map((r) => r.repo));
  const add = p.adds && <AddProject pick={pick} refused={refused} clear={() => setRefused("")} />;
  return (
    <nav className={p.small ? "projects small" : "projects"} aria-label="Projects and tasks">
      <button
        type="button"
        className="new-task"
        title="New task"
        aria-label="New task"
        aria-current={p.fresh || undefined}
        onClick={p.onNew}
      >
        <Mark size={p.small ? 48 : 32} />
        {!p.small && <span>New task</span>}
        {!p.small && desktop && <kbd>Ctrl N</kbd>}
      </button>
      {p.small ? (
        <hr />
      ) : (
        <div className="projects-head">
          <h2>Projects</h2>
          {add}
        </div>
      )}
      <div className="tiles">
        {shown.map((r) => {
          const open = r.repo === here;
          const n = open ? p.waiting : r.waiting;
          const name = repoName(r.repo);
          const button = (
            <button
              key={r.repo}
              type="button"
              className="project"
              style={{ "--tint": colours.get(r.repo) } as React.CSSProperties}
              title={`${name}\n${r.repo}`}
              aria-label={n ? `${name}, ${n} waiting for you` : name}
              aria-current={open || undefined}
              onClick={() => !open && void pick(r.repo)}
            >
              <i className="square">{initials(r.repo)}</i>
              {!p.small && <span>{name}</span>}
              {n > 0 && <b className="badge">{n > 9 ? "9+" : n}</b>}
            </button>
          );
          const row =
            p.small || !p.adds || !r.removable ? (
              button
            ) : (
              <div className="has-do" key={r.repo}>
                {button}
                <button
                  type="button"
                  className="row-do"
                  title="Take off the list"
                  aria-label={`Take ${name} off the list`}
                  onClick={() => void remove(r.repo)}
                >
                  <Icon name="x" />
                </button>
              </div>
            );
          return open && !p.small ? (
            <div className="open-project" key={r.repo}>
              <div className="open-head">
                {row}
                {p.onGit && (
                  <button
                    type="button"
                    className="ib"
                    title="Git: branches and history"
                    aria-label="Git: branches and history"
                    aria-pressed={p.git}
                    onClick={p.onGit}
                  >
                    <Icon name="git-branch" />
                  </button>
                )}
              </div>
              {p.children}
            </div>
          ) : (
            row
          );
        })}
      </div>
      {p.small && add}
    </nav>
  );
}

/** "Add a project": the system's folder dialog in the desktop app, a box for a folder's full path in a browser. */
function AddProject(p: {
  pick: (repo: string) => Promise<boolean>;
  refused: string;
  clear: () => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const shut = () => {
    setOpen(false);
    p.clear();
  };
  useDismiss(open || p.refused !== "", box, shut);
  const add = async () => {
    if (!desktop) return setOpen(!open);
    const folder = await desktop.pickFolder();
    if (folder !== null) void p.pick(folder);
  };
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const typed = String(new FormData(e.currentTarget).get("folder") ?? "").trim();
    if (typed && (await p.pick(typed))) shut();
  };
  return (
    <div className="pop add" ref={box}>
      <button
        type="button"
        className="ib"
        title="Add a project"
        aria-label="Add a project"
        aria-expanded={open}
        onClick={add}
      >
        <Icon name="plus" />
      </button>
      {(open || p.refused) && (
        <div className="pop-panel">
          {open && (
            <form onSubmit={submit}>
              <input
                name="folder"
                // biome-ignore lint/a11y/noAutofocus: the box opens on the human's click and its one field takes focus
                autoFocus
                aria-label="Folder path"
                placeholder="Full path of a folder"
                spellCheck={false}
                autoComplete="off"
              />
              <button type="submit" className="primary">
                Open
              </button>
            </form>
          )}
          {p.refused && (
            <p className="note" role="alert">
              {p.refused}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
