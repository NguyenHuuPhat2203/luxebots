import { useState } from "react";
import type { GitAct, GitRef } from "../../../src/core/wire.ts";
import { count } from "../format.ts";
import { branchLists, branchName } from "../commit_graph.ts";
import { timeAgo } from "../shared.tsx";
import type { Git } from "../useGit.ts";
import Icon from "./Icon.tsx";

/** Where the new branch that is being named starts: a `ref` or a commit, and what it is called; null: none is. */
export type Asked = { from: string; label: string } | null;

/** The branches: on this machine, then those only the remote has. A click on one shows what can be done with it. */
export default function Branches(p: {
  git: Git;
  titles: Record<string, string>;
  locked: boolean;
  asked: Asked;
  setAsked: (a: Asked) => void;
  /** false: it was not done */
  act: (a: GitAct) => Promise<boolean>;
  onShow: (ref: string) => void;
  onTask: (channel: string) => void;
}) {
  const { git, act, asked, setAsked } = p;
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(""); // the branch whose actions show
  const { local, remote } = branchLists(git.refs, git.branch, q);
  const here = git.refs.find((r) => r.kind === "branch" && r.name === git.branch);
  const start = here ?? local[0];
  const rows = (refs: readonly GitRef[]) => (
    <ul className="gt-branches">
      {refs.map((r) => (
        <Branch
          key={r.ref}
          r={r}
          on={r.ref === here?.ref}
          branch={git.branch}
          title={r.task === undefined ? undefined : (p.titles[r.task] ?? "a task")}
          open={open === r.ref}
          onOpen={() => setOpen(open === r.ref ? "" : r.ref)}
          still={p.locked || git.busy}
          locked={p.locked}
          act={act}
          onShow={() => p.onShow(r.ref)}
          onTask={() => r.task !== undefined && p.onTask(r.task)}
        />
      ))}
    </ul>
  );
  return (
    <div className="gt-list">
      <div className="gt-find">
        <input
          type="search"
          placeholder="Find a branch"
          aria-label="Find a branch"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button
          type="button"
          disabled={p.locked || !start}
          onClick={() => start && setAsked({ from: start.ref, label: start.name })}
        >
          New branch
        </button>
      </div>
      {asked && (
        <NewBranch
          key={asked.from}
          at={asked}
          busy={git.busy}
          locked={p.locked}
          act={act}
          onClose={() => setAsked(null)}
        />
      )}
      <h4>
        On this machine<small>{local.length}</small>
      </h4>
      {local.length > 0 ? rows(local) : <p className="work-none">None by that name.</p>}
      {remote.length > 0 && (
        <>
          <h4>
            Only on the remote<small>{remote.length}</small>
          </h4>
          {rows(remote)}
        </>
      )}
    </div>
  );
}

function NewBranch(p: {
  at: NonNullable<Asked>;
  busy: boolean;
  locked: boolean;
  act: (a: GitAct) => Promise<boolean>;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [go, setGo] = useState(!p.busy);
  const real = branchName(name);
  return (
    <form
      className="gt-new"
      onSubmit={(e) => {
        e.preventDefault();
        if (real === "" || p.locked) return;
        const made = p.act({ do: "create", name: real, from: p.at.from, go: go && !p.busy });
        void made.then((ok) => ok && p.onClose());
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        p.onClose();
      }}
    >
      <label>
        New branch from {p.at.label}
        <input
          // biome-ignore lint/a11y/noAutofocus: the human just asked for this form, to type the name
          autoFocus
          placeholder="its name, for example fix-login"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      {real !== name && real !== "" && <small>It will be called {real}</small>}
      <label className="check">
        <input
          type="checkbox"
          checked={go && !p.busy}
          disabled={p.busy}
          onChange={(e) => setGo(e.target.checked)}
        />
        Switch my folder to it
      </label>
      <div className="gt-acts">
        <button type="submit" className="primary" disabled={real === "" || p.locked}>
          Create
        </button>
        <button type="button" className="ghost" onClick={p.onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Branch(p: {
  r: GitRef;
  /** the folder is on it */
  on: boolean;
  /** the branch the folder is on */
  branch: string | null;
  /** the task whose copy of the code it is */
  title: string | undefined;
  open: boolean;
  onOpen: () => void;
  /** the folder's files must stay as they are */
  still: boolean;
  locked: boolean;
  act: (a: GitAct) => Promise<boolean>;
  onShow: () => void;
  onTask: () => void;
}) {
  const { r, on, act } = p;
  const { ahead = 0, behind = 0, name: follows = "" } = r.follows ?? {};
  const local = r.kind === "branch";
  const apart = r.elsewhere !== undefined; // open in another folder: git lets it be neither switched to nor deleted
  const says = [
    on ? "your folder is on it" : "",
    p.title !== undefined ? `task: ${p.title}` : apart ? `open in ${r.elsewhere}` : "",
    ahead ? `${count(ahead, "commit")} to push` : "",
    behind ? `${count(behind, "commit")} to pull` : "",
    timeAgo(r.at) === "now" ? "just now" : `${timeAgo(r.at)} ago`,
  ].filter(Boolean);
  return (
    <li className={on ? "on" : undefined}>
      <button
        type="button"
        className="gt-branch"
        aria-expanded={p.open}
        title={follows ? `${r.name}, follows ${follows}` : r.name}
        onClick={p.onOpen}
      >
        <Icon name={local ? "git-branch" : "globe"} />
        <span>
          <b>{r.name}</b>
          <small>{says.join(" · ")}</small>
        </span>
        <Icon name={p.open ? "chevron-down" : "chevron-right"} />
      </button>
      {p.open && (
        <div className="gt-acts">
          {p.title !== undefined && (
            <button type="button" onClick={p.onTask}>
              Open its task
            </button>
          )}
          {!on && !apart && (
            <button
              type="button"
              disabled={p.still}
              title={
                local
                  ? "Your folder's files become this branch's"
                  : "Makes the branch here, and your folder switches to it"
              }
              onClick={() => void act({ do: "switch", ref: r.ref })}
            >
              Switch to it
            </button>
          )}
          <button type="button" onClick={p.onShow}>
            Its history
          </button>
          {!on && p.branch !== null && (
            <button
              type="button"
              disabled={p.still}
              onClick={() => {
                if (window.confirm(`Merge ${r.name} into ${p.branch}?`))
                  void act({ do: "merge", ref: r.ref });
              }}
            >
              Merge into {p.branch}
            </button>
          )}
          {local && !on && !apart && (
            <button
              type="button"
              className="danger"
              disabled={p.locked}
              onClick={() => void act({ do: "delete", ref: r.ref })}
            >
              Delete
            </button>
          )}
        </div>
      )}
    </li>
  );
}
