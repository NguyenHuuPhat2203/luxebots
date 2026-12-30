import Avatar from "./Avatar.tsx";
import { DEVELOPER } from "../chat_list.ts";
import type { Approval } from "../../../src/core/wire.ts";
import { APPROVALS, type Mode, type TaskLocation, TEAM } from "../types.ts";

/** Over the composer of a new task: the team, and the question. The ones who will not work on it are greyed. */
export function Hello(p: { name: string; mode: Mode }) {
  const what = p.mode === "analysis" ? "What should we look into" : "What should we build";
  return (
    <div className="hello">
      <div className="gang" aria-hidden>
        {TEAM.map((r) => (
          <span key={r} className={p.mode !== "team" && r !== DEVELOPER ? "face away" : "face"}>
            <Avatar name={r} size={52} />
          </span>
        ))}
      </div>
      <h1>{p.name ? `${what}, ${p.name}?` : `${what}?`}</h1>
    </div>
  );
}

const HOW =
  "The team plans, codes and tests. You approve the requirements, the plan and the result. Between them its commands run without asking.";

const ANALYSIS =
  "One agent reads your data, computes and draws charts you can click. It works in your folder and leaves the raw data as it is.";

/** Where one agent works, in words, and the button that picks the other place. */
const WHERE: Record<TaskLocation, { how: string; other: string }> = {
  copy: {
    how: "The software engineer works in its own copy of the code. Your folder changes only when you say so.",
    other: "Work in my folder",
  },
  folder: {
    how: "The software engineer works straight in your folder. You look at the change at the end.",
    other: "Use its own copy",
  },
};

/** Under it: what the picked mode means, and for one agent where it works (`onPlace` null: the project is no git
 *  repository, so there is no copy to pick); before that, what has to be done first: signing in (`signedOut`;
 *  `onSignIn` null: not from this page), or turning the team on where it is off. `approval`: what the agent asks before
 *  (`onApproval` null: not changed from here). */
export function How(p: {
  mode: Mode;
  place: TaskLocation;
  onPlace: ((place: TaskLocation) => void) | null;
  teamOn: boolean;
  onTurnOn: (() => void) | null;
  signedOut: boolean;
  onSignIn: (() => void) | null;
  approval: Approval | null;
  onApproval: ((mode: Approval) => void) | null;
}) {
  if (p.signedOut)
    return (
      <p className="how" role="status">
        Sign in first{!p.onSignIn && " in the luxebots app"}, so the agents can work.{" "}
        {p.onSignIn && (
          <button type="button" onClick={p.onSignIn}>
            Sign in
          </button>
        )}
      </p>
    );
  if (p.mode === "team" && !p.teamOn)
    return (
      <p className="how" role="status">
        The team is turned off here.{" "}
        {p.onTurnOn ? (
          <button type="button" onClick={p.onTurnOn}>
            Turn it on
          </button>
        ) : (
          "Ask the server's admin to turn it on."
        )}
      </p>
    );
  if (p.mode === "team") return <p className="how">{HOW}</p>;
  const { onApproval } = p;
  const asks = onApproval ? (
    <select
      aria-label="What the agent asks you before"
      value={p.approval ?? undefined}
      onChange={(e) => onApproval(e.target.value as Approval)}
    >
      {APPROVALS.map((a) => (
        <option key={a.mode} value={a.mode}>
          {a.name}
        </option>
      ))}
    </select>
  ) : (
    APPROVALS.find((a) => a.mode === p.approval)?.says
  );
  if (p.mode === "analysis")
    return (
      <p className="how">
        {ANALYSIS}
        <br />
        {asks}
      </p>
    );
  const { onPlace } = p;
  const { how, other } = WHERE[p.place];
  return (
    <p className="how">
      {how}{" "}
      {onPlace && (
        <button type="button" onClick={() => onPlace(p.place === "copy" ? "folder" : "copy")}>
          {other}
        </button>
      )}
      <br />
      {asks}
    </p>
  );
}
