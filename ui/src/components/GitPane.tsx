import type { ReactNode } from "react";
import type { ChannelMessage } from "../../../src/core/wire.ts";
import { count } from "../format.ts";
import { ALL, type Git, type GitRead, useGit } from "../useGit.ts";
import Branches, { type Asked } from "./Branches.tsx";
import History from "./History.tsx";
import Icon, { type IconName } from "./Icon.tsx";
import Uncommitted from "./Uncommitted.tsx";
import "../styles/changes.css";
import "../styles/files.css";
import "../styles/git.css";

export type GitTab = "changes" | "history" | "branches";
const TABS = { changes: "Changes", history: "History", branches: "Branches" } as const;

/** What is not committed in the project's folder, for the Changes part: how many files, and the form that commits them. */
export type Rest = { files: number; form: ReactNode };

/** The Git pane: `Changes` (the open chat's, drawn by `changes`, with what is not committed in the folder), and of the
 *  project's folder the `History`, small, whose commits open in the Git graph (`onGraph`), and the `Branches`. The bar over
 *  them has the branch the folder is on, and Fetch, Pull and Push. A page whose code is elsewhere (`folder` false: a company
 *  server's) has the changes alone. */
export default function GitPane(p: {
  folder: boolean;
  subscribe: (fn: (m: ChannelMessage) => void) => () => void;
  titles: Record<string, string>;
  /** opens the chat (or the feature) whose copy a branch is */
  onTask: (channel: string) => void;
  tab: GitTab;
  onTab: (tab: GitTab) => void;
  /** the branch that is being named */
  asked: Asked;
  setAsked: (a: Asked) => void;
  /** opens the Git graph, at the commit `id` ("": at none) */
  onGraph: (id: string) => void;
  changes: (rest: Rest | null) => ReactNode;
}) {
  return p.folder ? <Folder {...p} /> : <div className="git">{p.changes(null)}</div>;
}

function Folder(p: Parameters<typeof GitPane>[0]) {
  const { tab } = p;
  const read = useGit(p.subscribe);
  const { git, act } = read;
  const locked = read.doing !== null;
  const showBranch = (ref: string) => {
    read.show(ref);
    p.onTab("history");
  };
  return (
    <div className="git">
      {git && <Bar read={read} git={git} />}
      <div className="gt-tabs">
        <fieldset className="seg" aria-label="What to show">
          {(Object.keys(TABS) as GitTab[]).map((t) => (
            <label key={t}>
              <input type="radio" name="git-tab" checked={tab === t} onChange={() => p.onTab(t)} />
              {TABS[t]}
            </label>
          ))}
        </fieldset>
        {git && (
          <button
            type="button"
            className="ib"
            title="Open the Git graph"
            aria-label="Open the Git graph"
            onClick={() => p.onGraph("")}
          >
            <Icon name="git-graph" />
          </button>
        )}
      </div>
      {(git || tab !== "changes") && <GitSay read={read} busy={tab === "branches"} />}
      {tab === "changes" &&
        p.changes(
          git && git.left.length > 0
            ? {
                files: git.left.length,
                form: <Uncommitted git={git} locked={locked} act={act} />,
              }
            : null,
        )}
      {git && tab === "history" && (
        <>
          <div className="gt-whose">
            <WhoseHistory read={{ ...read, git }} />
          </div>
          <History git={git} onOpen={p.onGraph} onMore={read.more} />
        </>
      )}
      {git && tab === "branches" && (
        <Branches
          git={git}
          titles={p.titles}
          locked={locked}
          asked={p.asked}
          setAsked={p.setAsked}
          act={act}
          onShow={showBranch}
          onTask={p.onTask}
        />
      )}
    </div>
  );
}

/** The branch the folder is on, and Fetch, Pull and Push with how many commits each would move. */
function Bar({ read, git }: { read: GitRead; git: Git }) {
  const { act, doing } = read;
  const { branch } = git;
  const here = git.refs.find((r) => r.kind === "branch" && r.name === branch);
  const { ahead = 0, behind = 0, name: follows } = here?.follows ?? {};
  const locked = doing !== null;
  const push = () => {
    const to = follows ?? "the remote, as a new branch";
    const what = follows ? count(ahead, "commit") : branch;
    if (window.confirm(`Push ${what} to ${to}? Everyone with access will see it.`))
      void act({ do: "push" });
  };
  const button = (
    icon: IconName,
    name: string,
    about: string,
    n: number,
    off: boolean,
    run: () => void,
  ) => (
    <button
      type="button"
      className={n ? "ib named" : "ib"}
      disabled={locked || off}
      title={`${name}: ${about}`}
      aria-label={n ? `${name} ${n}` : name}
      onClick={run}
    >
      <Icon name={doing === name.toLowerCase() ? "loader-circle" : icon} />
      {n > 0 && <span>{n}</span>}
    </button>
  );
  return (
    <header className="gt-bar">
      <h2 title="The branch your folder is on">
        <Icon name="git-branch" />
        <span>{branch ?? (git.head ? "on no branch" : "no commit yet")}</span>
      </h2>
      {git.remote && (
        <>
          {button(
            "refresh-cw",
            "Fetch",
            "ask the remote what is new. Your files stay as they are.",
            0,
            false,
            () => void act({ do: "fetch" }),
          )}
          {button(
            "arrow-down",
            "Pull",
            follows
              ? `take the new commits of ${follows}`
              : "this branch follows no remote one yet",
            behind,
            !follows || git.busy,
            () => void act({ do: "pull" }),
          )}
          {button(
            "arrow-up",
            "Push",
            follows ? `send your new commits to ${follows}` : "send this branch to the remote",
            ahead,
            !branch || (!!follows && ahead === 0),
            push,
          )}
        </>
      )}
    </header>
  );
}

/** Whose history is shown: every branch's, or one's. */
export function WhoseHistory({ read }: { read: GitRead & { git: Git } }) {
  return (
    <select
      aria-label="Whose history"
      value={read.only}
      onChange={(e) => read.show(e.target.value)}
    >
      <option value={ALL}>All branches</option>
      {read.git.refs
        .filter((r) => r.kind !== "tag")
        .map((r) => (
          <option key={r.ref} value={r.ref}>
            {r.name}
          </option>
        ))}
    </select>
  );
}

/** What there is to say over the branches and commits: why there are none, that the folder is in use (where `busy` keeps
 *  something from being done), what the last act did. */
export function GitSay({ read, busy }: { read: GitRead; busy: boolean }) {
  const { git, why, said } = read;
  if (!git)
    return (
      <p className="work-none fl-none" role="status">
        {git === null
          ? "This project's folder is not a git repository of its own, so it has no history to show."
          : why || "Loading…"}
      </p>
    );
  return (
    <>
      {busy && git.busy && (
        <p className="gt-say">
          An agent is working in your folder, or left a change that waits for your answer. Until
          then its branch cannot be changed.
        </p>
      )}
      {(said || why) && (
        <p
          className={said?.bad || why ? "gt-say bad" : "gt-say"}
          role={said?.bad ? "alert" : "status"}
        >
          <span>{said?.text ?? why}</span>
          <button type="button" className="ib" aria-label="Dismiss" onClick={read.dismiss}>
            <Icon name="x" />
          </button>
        </p>
      )}
    </>
  );
}
