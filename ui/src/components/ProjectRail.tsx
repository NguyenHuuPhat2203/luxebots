import type { ReactNode } from "react";
import type { ProjectRow } from "../../../src/core/wire.ts";
import { desktop } from "../desktop.ts";
import { tints } from "../project_tile.ts";
import type { ProjectAccess } from "../types.ts";
import { useProjects } from "../useProjects.ts";
import AddProject from "./AddProject.tsx";
import Mark from "./LogoMark.tsx";
import ProjectEntry from "./ProjectEntry.tsx";

const SMALL_MARK_SIZE_PX: number = 48;
const MARK_SIZE_PX: number = 32;

type ProjectRailProps = {
  access: ProjectAccess | null;
  waitingCount: number;
  isNewTask: boolean;
  onNew: () => void;
  isFolded: boolean;
  canAddProjects: boolean;
  onGit: (() => void) | null;
  isGitShown: boolean;
  children: ReactNode;
};

type NewTaskButtonProps = Pick<ProjectRailProps, "isFolded" | "isNewTask" | "onNew">;

function NewTaskButton({ isFolded, isNewTask, onNew }: NewTaskButtonProps): ReactNode {
  return (
    <button
      type="button"
      className="new-task"
      title="New task"
      aria-label="New task"
      aria-current={isNewTask || undefined}
      onClick={onNew}
    >
      <Mark size={isFolded ? SMALL_MARK_SIZE_PX : MARK_SIZE_PX} />
      {!isFolded && <span>New task</span>}
      {!isFolded && desktop && <kbd>Ctrl N</kbd>}
    </button>
  );
}

const withOpenProject = (rows: ProjectRow[], openRepo: string): ProjectRow[] =>
  rows.some((row) => row.project === openRepo) || !openRepo
    ? rows
    : [{ project: openRepo, waiting: 0, running: 0, removable: false }, ...rows];

export default function ProjectRail(props: ProjectRailProps): ReactNode {
  const {
    access: account,
    waitingCount,
    isFolded,
    canAddProjects,
    onGit,
    isGitShown,
    children,
  } = props;
  const { rows, refusal, clearRefusal, pick, remove } = useProjects();
  const openRepo = account?.project ?? "";
  const shown = withOpenProject(rows, openRepo);
  const colours = tints(shown.map((row) => row.project));
  const add = canAddProjects && <AddProject pick={pick} refused={refusal} clear={clearRefusal} />;
  return (
    <nav className={isFolded ? "projects small" : "projects"} aria-label="Projects and tasks">
      <NewTaskButton isFolded={isFolded} isNewTask={props.isNewTask} onNew={props.onNew} />
      {isFolded ? (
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
            key={row.project}
            row={row}
            isOpen={row.project === openRepo}
            waitingCount={row.project === openRepo ? waitingCount : row.waiting}
            colour={colours.get(row.project)}
            small={isFolded}
            canAddProjects={canAddProjects}
            pick={pick}
            remove={remove}
            onGit={onGit}
            gitShown={isGitShown}
          >
            {children}
          </ProjectEntry>
        ))}
      </div>
      {isFolded && add}
    </nav>
  );
}
