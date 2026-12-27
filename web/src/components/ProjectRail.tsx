import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import type { ProjectRow } from "../../../src/core/wire.ts";
import { call, post } from "../api.ts";
import { desktop } from "../desktop.ts";
import { repoName } from "../dock.ts";
import { initials, tint } from "../projects.ts";
import { useDismiss, usePoll } from "../shared.tsx";
import type { Me } from "../types.ts";
import Icon from "./Icon.tsx";
import Mark from "./Mark.tsx";

/** How often the rail asks how many slips wait in the other projects, in ms: the stream only speaks of the open one. */
const POLL_MS = 5000;

/** The projects down the left edge: the mark (a new task), a tile for each project with how many slips wait in it, and on
 *  a personal install "Add a project". Picking one points the page at it: the server says so on the stream, and the page
 *  loads again. `waiting` is the open project's own count, live. */
export default function ProjectRail(p: {
  me: Me | null;
  waiting: number;
  fresh: boolean; // a new task is on screen
  onNew: () => void;
}) {
  const [rows, setRows] = useState<ProjectRow[]>([]);
  const [refused, setRefused] = useState(""); // why the server kept the project
  const load = useCallback(async () => {
    const r = await call<ProjectRow[]>("/api/projects");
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
  const shown =
    rows.some((r) => r.repo === here) || !here ? rows : [{ repo: here, waiting: 0 }, ...rows];
  return (
    <nav className="rail-projects" aria-label="Projects">
      <button
        type="button"
        className="tile home"
        title="New task"
        aria-label="New task"
        aria-current={p.fresh || undefined}
        onClick={p.onNew}
      >
        <Mark size={44} />
      </button>
      <hr />
      <div className="tiles">
        {shown.map((r) => {
          const n = r.repo === here ? p.waiting : r.waiting;
          const name = repoName(r.repo);
          return (
            <button
              key={r.repo}
              type="button"
              className="tile"
              style={{ "--tint": tint(r.repo) } as React.CSSProperties}
              title={`${name}\n${r.repo}`}
              aria-label={n ? `${name}, ${n} waiting for you` : name}
              aria-current={(r.repo === here && !p.fresh) || undefined}
              onClick={() => r.repo !== here && void pick(r.repo)}
            >
              {initials(r.repo)}
              {n > 0 && <b className="badge">{n > 9 ? "9+" : n}</b>}
            </button>
          );
        })}
      </div>
      {p.me?.user === "" && (
        <AddProject pick={pick} refused={refused} clear={() => setRefused("")} />
      )}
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
        className="tile"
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
