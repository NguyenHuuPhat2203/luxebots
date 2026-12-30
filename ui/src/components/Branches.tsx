import {
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useState,
} from "react";
import type { GitAct, GitRef } from "../../../src/core/wire.ts";
import { branchLists, branchName } from "../commit_graph.ts";
import { count } from "../format.ts";
import { timeAgo } from "../shared.tsx";
import type { Git } from "../useGit.ts";
import Icon from "./Icon.tsx";

export type NewBranchRequest = { from: string; label: string } | null;

type BranchesProps = {
  git: Git;
  titles: Record<string, string>;
  locked: boolean;
  newBranchRequest: NewBranchRequest;
  setNewBranchRequest: (request: NewBranchRequest) => void;
  act: (action: GitAct) => Promise<boolean>;
  onShow: (ref: string) => void;
  onTask: (channel: string) => void;
};

export default function Branches({
  git,
  titles,
  locked,
  newBranchRequest,
  setNewBranchRequest,
  act,
  onShow,
  onTask,
}: BranchesProps): ReactNode {
  const [query, setQuery] = useState("");
  const [expandedRef, setExpandedRef] = useState("");
  const { local, remote } = branchLists(git.refs, git.branch, query);
  const currentBranch = git.refs.find((ref) => ref.kind === "branch" && ref.name === git.branch);
  const newBranchBase = currentBranch ?? local[0];
  const branchRows = (refs: readonly GitRef[]): ReactNode => (
    <ul className="git-branches">
      {refs.map((ref) => (
        <Branch
          key={ref.ref}
          gitRef={ref}
          isCurrent={ref.ref === currentBranch?.ref}
          branch={git.branch}
          title={ref.channel === undefined ? undefined : (titles[ref.channel] ?? "a task")}
          isExpanded={expandedRef === ref.ref}
          onToggle={(): void => setExpandedRef(expandedRef === ref.ref ? "" : ref.ref)}
          locked={locked}
          busy={git.busy}
          act={act}
          onShow={(): void => onShow(ref.ref)}
          onTask={(): void => {
            if (ref.channel !== undefined) onTask(ref.channel);
          }}
        />
      ))}
    </ul>
  );
  return (
    <div className="git-list">
      <div className="git-find">
        <input
          type="search"
          placeholder="Find a branch"
          aria-label="Find a branch"
          value={query}
          onChange={(event: ChangeEvent<HTMLInputElement>): void => setQuery(event.target.value)}
        />
        <button
          type="button"
          disabled={locked || !newBranchBase}
          onClick={(): void => {
            if (newBranchBase)
              setNewBranchRequest({ from: newBranchBase.ref, label: newBranchBase.name });
          }}
        >
          New branch
        </button>
      </div>
      {newBranchRequest && (
        <NewBranch
          key={newBranchRequest.from}
          base={newBranchRequest}
          busy={git.busy}
          locked={locked}
          act={act}
          onClose={(): void => setNewBranchRequest(null)}
        />
      )}
      <h4>
        On this machine<small>{local.length}</small>
      </h4>
      {local.length > 0 ? branchRows(local) : <p className="work-none">None by that name.</p>}
      {remote.length > 0 && (
        <>
          <h4>
            Only on the remote<small>{remote.length}</small>
          </h4>
          {branchRows(remote)}
        </>
      )}
    </div>
  );
}

type NewBranchProps = {
  base: NonNullable<NewBranchRequest>;
  busy: boolean;
  locked: boolean;
  act: (action: GitAct) => Promise<boolean>;
  onClose: () => void;
};

function focusWhenShown(element: HTMLInputElement | null): void {
  element?.focus();
}

function NewBranch({ base, busy, locked, act, onClose }: NewBranchProps): ReactNode {
  const [name, setName] = useState("");
  const [switchAfterCreate, setSwitchAfterCreate] = useState(!busy);
  const validName = branchName(name);
  return (
    <form
      className="git-new"
      onSubmit={(event: FormEvent): void => {
        event.preventDefault();
        if (validName === "" || locked) return;
        const created = act({
          do: "create",
          name: validName,
          from: base.from,
          go: switchAfterCreate && !busy,
        });
        void created.then((succeeded: boolean): void => {
          if (succeeded) onClose();
        });
      }}
      onKeyDown={(event: KeyboardEvent): void => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        onClose();
      }}
    >
      <label>
        New branch from {base.label}
        <input
          ref={focusWhenShown}
          placeholder="its name, for example fix-login"
          value={name}
          onChange={(event: ChangeEvent<HTMLInputElement>): void => setName(event.target.value)}
        />
      </label>
      {validName !== name && validName !== "" && <small>It will be called {validName}</small>}
      <label className="check">
        <input
          type="checkbox"
          checked={switchAfterCreate && !busy}
          disabled={busy}
          onChange={(event: ChangeEvent<HTMLInputElement>): void =>
            setSwitchAfterCreate(event.target.checked)
          }
        />
        Switch my folder to it
      </label>
      <div className="git-actions">
        <button type="submit" className="primary" disabled={validName === "" || locked}>
          Create
        </button>
        <button type="button" className="ghost" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

type BranchProps = {
  gitRef: GitRef;
  isCurrent: boolean;
  branch: string | null;
  title: string | undefined;
  isExpanded: boolean;
  onToggle: () => void;
  locked: boolean;
  busy: boolean;
  act: (action: GitAct) => Promise<boolean>;
  onShow: () => void;
  onTask: () => void;
};

function taskOrFolder(title: string | undefined, elsewhere: string | undefined): string {
  if (title !== undefined) return `task: ${title}`;
  return elsewhere === undefined ? "" : `open in ${elsewhere}`;
}

function branchFacts({ gitRef, isCurrent, title }: BranchProps): string[] {
  const { ahead = 0, behind = 0 } = gitRef.follows ?? {};
  const age = timeAgo(gitRef.committedAt);
  return [
    isCurrent ? "your folder is on it" : "",
    taskOrFolder(title, gitRef.elsewhere),
    ahead ? `${count(ahead, "commit")} to push` : "",
    behind ? `${count(behind, "commit")} to pull` : "",
    age === "now" ? "just now" : `${age} ago`,
  ].filter(Boolean);
}

function Branch(props: BranchProps): ReactNode {
  const { gitRef, isCurrent, isExpanded, onToggle } = props;
  const follows = gitRef.follows?.name ?? "";
  return (
    <li className={isCurrent ? "current" : undefined}>
      <button
        type="button"
        className="git-branch"
        aria-expanded={isExpanded}
        title={follows ? `${gitRef.name}, follows ${follows}` : gitRef.name}
        onClick={onToggle}
      >
        <Icon name={gitRef.kind === "branch" ? "git-branch" : "globe"} />
        <span>
          <b>{gitRef.name}</b>
          <small>{branchFacts(props).join(" · ")}</small>
        </span>
        <Icon name={isExpanded ? "chevron-down" : "chevron-right"} />
      </button>
      {isExpanded && <BranchActions {...props} />}
    </li>
  );
}

function BranchActions({
  gitRef,
  isCurrent,
  branch,
  title,
  locked,
  busy,
  act,
  onShow,
  onTask,
}: BranchProps): ReactNode {
  const isLocal = gitRef.kind === "branch";
  const isCheckedOutElsewhere = gitRef.elsewhere !== undefined;
  const isFolderLocked = locked || busy;
  return (
    <div className="git-actions">
      {title !== undefined && (
        <button type="button" onClick={onTask}>
          Open its task
        </button>
      )}
      {!isCurrent && !isCheckedOutElsewhere && (
        <button
          type="button"
          disabled={isFolderLocked}
          title={
            isLocal
              ? "Your folder's files become this branch's"
              : "Makes the branch here, and your folder switches to it"
          }
          onClick={(): void => void act({ do: "switch", ref: gitRef.ref })}
        >
          Switch to it
        </button>
      )}
      <button type="button" onClick={onShow}>
        Its history
      </button>
      {!isCurrent && branch !== null && (
        <button
          type="button"
          disabled={isFolderLocked}
          onClick={(): void => {
            if (window.confirm(`Merge ${gitRef.name} into ${branch}?`))
              void act({ do: "merge", ref: gitRef.ref });
          }}
        >
          Merge into {branch}
        </button>
      )}
      {isLocal && !isCurrent && !isCheckedOutElsewhere && (
        <button
          type="button"
          className="danger"
          disabled={locked}
          onClick={(): void => void act({ do: "delete", ref: gitRef.ref })}
        >
          Delete
        </button>
      )}
    </div>
  );
}
