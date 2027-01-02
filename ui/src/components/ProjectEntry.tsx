import type { CSSProperties, ReactNode } from "react";
import type { ProjectRow } from "../../../src/core/wire.ts";
import { repoName } from "../dock.ts";
import { initials } from "../project_tile.ts";
import Icon from "./Icon.tsx";

const MAX_BADGE_COUNT: number = 9;

export type ProjectEntryProps = {
  row: ProjectRow;
  isOpen: boolean;
  waitingCount: number;
  colour: string | undefined;
  small: boolean;
  canAddProjects: boolean;
  pick: (repo: string) => Promise<boolean>;
  remove: (repo: string) => Promise<void>;
  onGit: (() => void) | null;
  gitShown: boolean;
  children: ReactNode;
};

function ProjectButton(props: ProjectEntryProps): ReactNode {
  const { row, isOpen, waitingCount, colour, small, pick } = props;
  const name = repoName(row.project);
  return (
    <button
      type="button"
      className="project"
      style={{ "--tint": colour } as CSSProperties}
      title={`${name}\n${row.project}`}
      aria-label={waitingCount ? `${name}, ${waitingCount} waiting for you` : name}
      aria-current={isOpen || undefined}
      onClick={(): void => {
        if (!isOpen) void pick(row.project);
      }}
    >
      <i className="square">{initials(row.project)}</i>
      {!small && <span>{name}</span>}
      {waitingCount > 0 && (
        <b className="badge">
          {waitingCount > MAX_BADGE_COUNT ? `${MAX_BADGE_COUNT}+` : waitingCount}
        </b>
      )}
    </button>
  );
}

export default function ProjectEntry(props: ProjectEntryProps): ReactNode {
  const { row, isOpen, small, canAddProjects, remove, onGit, gitShown, children } = props;
  const button = <ProjectButton {...props} />;
  const entry =
    small || !canAddProjects || !row.removable ? (
      button
    ) : (
      <div className="has-row-action">
        {button}
        <button
          type="button"
          className="row-action"
          title="Take off the list"
          aria-label={`Take ${repoName(row.project)} off the list`}
          onClick={(): void => void remove(row.project)}
        >
          <Icon name="x" />
        </button>
      </div>
    );
  if (!isOpen || small) return entry;
  return (
    <div className="open-project">
      <div className="open-head">
        {entry}
        {onGit && (
          <button
            type="button"
            className="icon-button"
            title="Git: branches and history"
            aria-label="Git: branches and history"
            aria-pressed={gitShown}
            onClick={onGit}
          >
            <Icon name="git-branch" />
          </button>
        )}
      </div>
      {children}
    </div>
  );
}
