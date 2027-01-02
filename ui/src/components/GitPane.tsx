import type { ReactNode, ChangeEvent } from "react";
import type { ChannelMessage, GitRef } from "../../../src/core/wire.ts";
import { count } from "../format.ts";
import { ALL, type Git, type GitRead, useGit } from "../useGit.ts";
import Branches, { type NewBranchRequest } from "./Branches.tsx";
import History from "./History.tsx";
import Icon, { type IconName } from "./Icon.tsx";
import Uncommitted from "./Uncommitted.tsx";
import "../styles/changes.css";
import "../styles/files.css";
import "../styles/git.css";

export type GitTab = "changes" | "history" | "branches";
const GIT_TABS: Record<GitTab, { label: string; icon: IconName }> = {
  changes: { label: "Changes", icon: "file-pen" },
  history: { label: "History", icon: "clock" },
  branches: { label: "Branches", icon: "git-branch" },
};

export type UncommittedChanges = { files: number; form: ReactNode };

type GitPaneProps = {
  folder: boolean;
  subscribe: (listener: (message: ChannelMessage) => void) => () => void;
  titles: Record<string, string>;
  onTask: (channel: string) => void;
  tab: GitTab;
  onTab: (tab: GitTab) => void;
  asked: NewBranchRequest;
  setAsked: (asked: NewBranchRequest) => void;
  onGraph: (id: string) => void;
  changes: (rest: UncommittedChanges | null) => ReactNode;
};

export default function GitPane(props: GitPaneProps): ReactNode {
  if (props.folder) return <FolderGitPane {...props} />;
  return <div className="git">{props.changes(null)}</div>;
}

function uncommittedOf(read: GitRead): UncommittedChanges | null {
  const { git, act, doing } = read;
  if (!git || git.left.length === 0) return null;
  return {
    files: git.left.length,
    form: <Uncommitted git={git} locked={doing !== null} act={act} />,
  };
}

function FolderGitPane(props: GitPaneProps): ReactNode {
  const { tab, onTab, onGraph, subscribe } = props;
  const read = useGit(subscribe);
  const { git } = read;
  const showBranch = (ref: string): void => {
    read.show(ref);
    onTab("history");
  };
  return (
    <div className="git">
      {git && <RemoteBar read={read} git={git} />}
      <GitTabs tab={tab} onTab={onTab} onGraph={git ? onGraph : null} />
      {(git || tab !== "changes") && <GitNotice read={read} busy={tab === "branches"} />}
      {tab === "changes" && props.changes(uncommittedOf(read))}
      {git && tab === "history" && (
        <>
          <div className="git-whose">
            <HistoryBranchSelect read={{ ...read, git }} />
          </div>
          <History git={git} onOpen={onGraph} onMore={read.more} />
        </>
      )}
      {git && tab === "branches" && (
        <Branches
          git={git}
          titles={props.titles}
          locked={read.doing !== null}
          newBranchRequest={props.asked}
          setNewBranchRequest={props.setAsked}
          act={read.act}
          onShow={showBranch}
          onTask={props.onTask}
        />
      )}
    </div>
  );
}

type GitTabsProps = {
  tab: GitTab;
  onTab: (tab: GitTab) => void;
  onGraph: ((id: string) => void) | null;
};

function GitTabs({ tab, onTab, onGraph }: GitTabsProps): ReactNode {
  return (
    <div className="git-tabs">
      <fieldset className="segmented" aria-label="What to show">
        {(Object.keys(GIT_TABS) as GitTab[]).map(
          (entry: GitTab): ReactNode => (
            <label key={entry} title={GIT_TABS[entry].label}>
              <input
                type="radio"
                name="git-tab"
                checked={tab === entry}
                onChange={(): void => onTab(entry)}
                aria-label={GIT_TABS[entry].label}
              />
              <Icon name={GIT_TABS[entry].icon} />
              <span>{GIT_TABS[entry].label}</span>
            </label>
          ),
        )}
      </fieldset>
      {onGraph && (
        <button
          type="button"
          className="icon-button"
          title="Open the Git graph"
          aria-label="Open the Git graph"
          onClick={(): void => onGraph("")}
        >
          <Icon name="git-graph" />
        </button>
      )}
    </div>
  );
}

function confirmPush(branch: string | null, follows: string | undefined, ahead: number): boolean {
  const target = follows ?? "the remote, as a new branch";
  const what = follows ? count(ahead, "commit") : branch;
  return window.confirm(`Push ${what} to ${target}? Everyone with access will see it.`);
}

function RemoteBar({ read, git }: { read: GitRead; git: Git }): ReactNode {
  const { branch } = git;
  const current = git.refs.find(
    (ref: GitRef): boolean => ref.kind === "branch" && ref.name === branch,
  );
  return (
    <header className="git-bar">
      <h2 title="The branch your folder is on">
        <Icon name="git-branch" />
        <span>{branch ?? (git.head ? "on no branch" : "no commit yet")}</span>
      </h2>
      {git.remote && <RemoteButtons read={read} git={git} follows={current?.follows} />}
    </header>
  );
}

type RemoteButtonsProps = { read: GitRead; git: Git; follows: GitRef["follows"] };

function RemoteButtons({ read, git, follows }: RemoteButtonsProps): ReactNode {
  const { act, doing } = read;
  const { branch } = git;
  const { ahead = 0, behind = 0, name: followed } = follows ?? {};
  const push = (): void => {
    if (confirmPush(branch, followed, ahead)) void act({ do: "push" });
  };
  const shared = { isLocked: doing !== null, doing };
  return (
    <>
      <RemoteButton
        {...shared}
        action="fetch"
        icon="refresh-cw"
        about="ask the remote what is new. Your files stay as they are."
        commits={0}
        isOff={false}
        onRun={(): void => void act({ do: "fetch" })}
      />
      <RemoteButton
        {...shared}
        action="pull"
        icon="arrow-down"
        about={
          followed ? `take the new commits of ${followed}` : "this branch follows no remote one yet"
        }
        commits={behind}
        isOff={!followed || git.busy}
        onRun={(): void => void act({ do: "pull" })}
      />
      <RemoteButton
        {...shared}
        action="push"
        icon="arrow-up"
        about={followed ? `send your new commits to ${followed}` : "send this branch to the remote"}
        commits={ahead}
        isOff={!branch || (!!followed && ahead === 0)}
        onRun={push}
      />
    </>
  );
}

type RemoteAction = "fetch" | "pull" | "push";
const REMOTE_LABELS: Record<RemoteAction, string> = { fetch: "Fetch", pull: "Pull", push: "Push" };

type RemoteButtonProps = {
  action: RemoteAction;
  icon: IconName;
  about: string;
  commits: number;
  isOff: boolean;
  isLocked: boolean;
  doing: GitRead["doing"];
  onRun: () => void;
};

function RemoteButton(props: RemoteButtonProps): ReactNode {
  const { action, icon, about, commits, isOff, isLocked, doing, onRun } = props;
  const label = REMOTE_LABELS[action];
  return (
    <button
      type="button"
      className={commits ? "icon-button named" : "icon-button"}
      disabled={isLocked || isOff}
      title={`${label}: ${about}`}
      aria-label={commits ? `${label} ${commits}` : label}
      onClick={onRun}
    >
      <Icon name={doing === action ? "loader-circle" : icon} />
      {commits > 0 && <span>{commits}</span>}
    </button>
  );
}

export function HistoryBranchSelect({ read }: { read: GitRead & { git: Git } }): ReactNode {
  return (
    <select
      aria-label="Whose history"
      value={read.only}
      onChange={(event: ChangeEvent<HTMLSelectElement>): void => read.show(event.target.value)}
    >
      <option value={ALL}>All branches</option>
      {read.git.refs
        .filter((ref: GitRef): boolean => ref.kind !== "tag")
        .map(
          (ref: GitRef): ReactNode => (
            <option key={ref.ref} value={ref.ref}>
              {ref.name}
            </option>
          ),
        )}
    </select>
  );
}

function noticeOfNoRepository(read: GitRead): string {
  if (read.git === null)
    return "This project's folder is not a git repository of its own, so it has no history to show.";
  return read.why || "Loading…";
}

export function GitNotice({ read, busy }: { read: GitRead; busy: boolean }): ReactNode {
  const { git, why, said } = read;
  if (!git)
    return (
      <p className="work-none file-none" role="status">
        {noticeOfNoRepository(read)}
      </p>
    );
  return (
    <>
      {busy && git.busy && (
        <p className="git-say">
          An agent is working in your folder, or left a change that waits for your answer. Until
          then its branch cannot be changed.
        </p>
      )}
      {(said || why) && (
        <p
          className={said?.bad || why ? "git-say bad" : "git-say"}
          role={said?.bad ? "alert" : "status"}
        >
          <span>{said?.text ?? why}</span>
          <button type="button" className="icon-button" aria-label="Dismiss" onClick={read.dismiss}>
            <Icon name="x" />
          </button>
        </p>
      )}
    </>
  );
}
