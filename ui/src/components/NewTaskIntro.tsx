import type { ChangeEvent, ReactNode } from "react";
import type { Approval } from "../../../src/core/wire.ts";
import {
  AGENT_CARDS,
  changesFiles,
  greetingOf,
  isAtWork,
  singleName,
  type TaskPick,
} from "../agent_pick.ts";
import { roleName } from "../format.ts";
import { APPROVALS, type TaskLocation } from "../types.ts";
import Avatar from "./Avatar.tsx";

const AVATAR_SIZE_PX: number = 52;

type HelloProps = { name: string; task: TaskPick; onTask: ((task: TaskPick) => void) | null };

export function TeamGreeting({ name, task, onTask }: HelloProps): ReactNode {
  const shown: TaskPick = onTask ? task : { ...task, isSquad: false, agent: "software-engineer" };
  const what = greetingOf(shown);
  return (
    <div className="hello">
      <div className="gang" aria-hidden={onTask ? undefined : true}>
        {AGENT_CARDS.map(({ agent }) => {
          const look = isAtWork(shown, agent) ? "face" : "face away";
          const face = <Avatar name={agent} size={AVATAR_SIZE_PX} />;
          if (!onTask) {
            return (
              <span key={agent} className={look}>
                {face}
              </span>
            );
          }
          return (
            <button
              key={agent}
              type="button"
              className={look}
              title={singleName(agent)}
              aria-label={singleName(agent)}
              aria-pressed={!task.isSquad && task.agent === agent}
              onClick={(): void => onTask({ ...task, isSquad: false, agent })}
            >
              {face}
            </button>
          );
        })}
      </div>
      <h1>{name ? `${what}, ${name}?` : `${what}?`}</h1>
    </div>
  );
}

const TEAM_EXPLANATION: string =
  "The team plans, codes and tests. You approve the requirements, the plan and the result. Between them its commands run without asking.";

const RESEARCH_EXPLANATION: string =
  "The team plans, runs experiments, has the method reviewed and writes a report. You sign each step.";

const ANALYSIS_EXPLANATION: string =
  "The data analyst reads your data, computes and draws charts you can click. It works in your folder and leaves the raw data as it is.";

const adviserExplanation = ({ agent }: TaskPick): string =>
  `${roleName(agent)} reads your project, runs commands that change nothing and advises. It changes no file.`;

const roleInSentence = ({ agent }: TaskPick): string => {
  const name = roleName(agent);
  return agent === "software-engineer" ? name.toLowerCase() : name;
};

type WorkPlace = { how: string; other: string };

const WORK_PLACES: Record<TaskLocation, WorkPlace> = {
  copy: {
    how: "The software engineer works in its own copy of the code. Your folder changes only when you say so.",
    other: "Work in my folder",
  },
  folder: {
    how: "The software engineer works straight in your folder. You look at the change at the end.",
    other: "Use its own copy",
  },
};

type HowProps = {
  task: TaskPick;
  place: TaskLocation;
  onPlace: ((place: TaskLocation) => void) | null;
  teamOn: boolean;
  onTurnOn: (() => void) | null;
  signedOut: boolean;
  onSignIn: (() => void) | null;
  approval: Approval | null;
  onApproval: ((mode: Approval) => void) | null;
};

function SignInFirst({ onSignIn }: Pick<HowProps, "onSignIn">): ReactNode {
  return (
    <p className="how" role="status">
      Sign in first{!onSignIn && " in the luxebots app"}, so the agents can work.{" "}
      {onSignIn && (
        <button type="button" onClick={onSignIn}>
          Sign in
        </button>
      )}
    </p>
  );
}

function TeamTurnedOff({ onTurnOn }: Pick<HowProps, "onTurnOn">): ReactNode {
  return (
    <p className="how" role="status">
      The team is turned off here.{" "}
      {onTurnOn ? (
        <button type="button" onClick={onTurnOn}>
          Turn it on
        </button>
      ) : (
        "Ask the server's admin to turn it on."
      )}
    </p>
  );
}

function ApprovalChoice({
  approval,
  onApproval,
}: Pick<HowProps, "approval" | "onApproval">): ReactNode {
  if (!onApproval) return APPROVALS.find((choice) => choice.mode === approval)?.says;
  return (
    <select
      aria-label="What the agent asks you before"
      value={approval ?? undefined}
      onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
        onApproval(event.target.value as Approval)
      }
    >
      {APPROVALS.map((choice) => (
        <option key={choice.mode} value={choice.mode}>
          {choice.name}
        </option>
      ))}
    </select>
  );
}

export function ModeExplanation(props: HowProps): ReactNode {
  const { task, place, onPlace, teamOn, onTurnOn, signedOut, onSignIn } = props;
  if (signedOut) return <SignInFirst onSignIn={onSignIn} />;
  if (task.isSquad && !teamOn) return <TeamTurnedOff onTurnOn={onTurnOn} />;
  if (task.isSquad) {
    return (
      <p className="how">{task.squad === "research" ? RESEARCH_EXPLANATION : TEAM_EXPLANATION}</p>
    );
  }
  const asks = <ApprovalChoice approval={props.approval} onApproval={props.onApproval} />;
  if (task.agent === "analyst" || !changesFiles(task.agent)) {
    return (
      <p className="how">
        {task.agent === "analyst" ? ANALYSIS_EXPLANATION : adviserExplanation(task)}
        <br />
        {asks}
      </p>
    );
  }
  const { how, other } = WORK_PLACES[place];
  return (
    <p className="how">
      {how.replace("software engineer", roleInSentence(task))}{" "}
      {onPlace && (
        <button type="button" onClick={(): void => onPlace(place === "copy" ? "folder" : "copy")}>
          {other}
        </button>
      )}
      <br />
      {asks}
    </p>
  );
}
