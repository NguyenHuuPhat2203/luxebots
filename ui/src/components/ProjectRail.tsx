import type { ReactNode } from "react";
import type { ProjectRow } from "../../../src/core/wire.ts";
import { desktop } from "../desktop.ts";
import { tints } from "../project_tile.ts";
import type { Me } from "../types.ts";
import { useProjects } from "../useProjects.ts";
import AddProject from "./AddProject.tsx";
import Mark from "./LogoMark.tsx";
import ProjectEntry from "./ProjectEntry.tsx";

const SMALL_MARK_SIZE_PX: number = 48;
const MARK_SIZE_PX: number = 32;

type ProjectRailProps = {
  me: Me | null;
  waiting: number;
  fresh: boolean;
  onNew: () => void;
  small: boolean;
  adds: boolean;
  onGit: (() => void) | null;
  git: boolean;
  children: ReactNode;
};

type NewTaskButtonProps = Pick<ProjectRailProps, "small" | "fresh" | "onNew">;

function NewTaskButton({ small, fresh, onNew }: NewTaskButtonProps): ReactNode {
  return (
    <button
      type="button"
      className="new-task"
      title="New task"
      aria-label="New task"
      aria-current={fresh || undefined}
      onClick={onNew}
    >
      <Mark size={small ? SMALL_MARK_SIZE_PX : MARK_SIZE_PX} />
      {!small && <span>New task</span>}
      {!small && desktop && <kbd>Ctrl N</kbd>}
    </button>
  );
}

const withOpenProject = (rows: ProjectRow[], openRepo: string): ProjectRow[] =>
  rows.some((row) => row.repo === openRepo) || !openRepo
    ? rows
    : [{ repo: openRepo, waiting: 0, removable: false }, ...rows];

export default function ProjectRail(props: ProjectRailProps): ReactNode {
  const { me: account, waiting, small, adds, onGit, git, children } = props;
  const { rows, refusal, clearRefusal, pick, remove } = useProjects();
  const openRepo = account?.repo ?? "";
  const shown = withOpenProject(rows, openRepo);
  const colours = tints(shown.map((row) => row.repo));
  const add = adds && <AddProject pick={pick} refused={refusal} clear={clearRefusal} />;
  return (
    <nav className={small ? "projects small" : "projects"} aria-label="Projects and tasks">
      <NewTaskButton small={small} fresh={props.fresh} onNew={props.onNew} />
      {small ? (
        <hr />
      ) : (
        <div className="projects-head">
          <h2>Projects</h2>
          {add}
        </div>
      )}
      <div className="tiles">
        {shown.map((row) => (
          <ProjectEntry
            key={row.repo}
            row={row}
            isOpen={row.repo === openRepo}
            waitingCount={row.repo === openRepo ? waiting : row.waiting}
            colour={colours.get(row.repo)}
            small={small}
            canAddProjects={adds}
            pick={pick}
            remove={remove}
            onGit={onGit}
            gitShown={git}
          >
            {children}
          </ProjectEntry>
        ))}
      </div>
      {small && add}
    </nav>
  );
}
