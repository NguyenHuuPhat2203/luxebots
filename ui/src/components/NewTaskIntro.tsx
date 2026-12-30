import type { ChangeEvent, ReactNode } from "react";
import type { Approval } from "../../../src/core/wire.ts";
import { DEVELOPER } from "../chat_list.ts";
import { APPROVALS, type Mode, type TaskLocation, TEAM } from "../types.ts";
import Avatar from "./Avatar.tsx";

const AVATAR_SIZE_PX: number = 52;

type HelloProps = { name: string; mode: Mode };

export function TeamGreeting({ name, mode }: HelloProps): ReactNode {
  const what = mode === "analysis" ? "What should we look into" : "What should we build";
  return (
    <div className="hello">
      <div className="gang" aria-hidden>
        {TEAM.map((role) => (
          <span key={role} className={mode !== "team" && role !== DEVELOPER ? "face away" : "face"}>
            <Avatar name={role} size={AVATAR_SIZE_PX} />
          </span>
        ))}
      </div>
      <h1>{name ? `${what}, ${name}?` : `${what}?`}</h1>
    </div>
  );
}

const TEAM_EXPLANATION: string =
  "The team plans, codes and tests. You approve the requirements, the plan and the result. Between them its commands run without asking.";

const ANALYSIS_EXPLANATION: string =
  "One agent reads your data, computes and draws charts you can click. It works in your folder and leaves the raw data as it is.";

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
  mode: Mode;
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
  const { mode, place, onPlace, teamOn, onTurnOn, signedOut, onSignIn } = props;
  if (signedOut) return <SignInFirst onSignIn={onSignIn} />;
  if (mode === "team" && !teamOn) return <TeamTurnedOff onTurnOn={onTurnOn} />;
  if (mode === "team") return <p className="how">{TEAM_EXPLANATION}</p>;
  const asks = <ApprovalChoice approval={props.approval} onApproval={props.onApproval} />;
  if (mode === "analysis")
    return (
      <p className="how">
        {ANALYSIS_EXPLANATION}
        <br />
        {asks}
      </p>
    );
  const { how, other } = WORK_PLACES[place];
  return (
    <p className="how">
      {how}{" "}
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
