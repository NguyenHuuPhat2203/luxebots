import Avatar from "./Avatar.tsx";
import { DEVELOPER } from "../chats.ts";
import { type Mode, TEAM } from "../types.ts";

/** Over the composer of a new task: the team, and the question. The ones who will not work on it are greyed. */
export function Hello(p: { name: string; mode: Mode }) {
  return (
    <div className="hello">
      <div className="gang" aria-hidden>
        {TEAM.map((r) => (
          <span key={r} className={p.mode === "one" && r !== DEVELOPER ? "face away" : "face"}>
            <Avatar name={r} size={45} />
          </span>
        ))}
      </div>
      <h1>{p.name ? `What should we build, ${p.name}?` : "What should we build?"}</h1>
    </div>
  );
}

const HOW: Record<Mode, string> = {
  one: "The software engineer starts right away. You look at the change at the end.",
  team: "The team plans, codes and tests. You approve the requirements, the plan and the result.",
};

/** Under it: what the picked mode means; before that, what has to be done first: signing in (`onSignIn`; null: someone
 *  is), or turning the team on where it is off. */
export function How(p: {
  mode: Mode;
  teamOn: boolean;
  onTurnOn: (() => void) | null;
  onSignIn: (() => void) | null;
}) {
  if (p.onSignIn)
    return (
      <p className="how" role="status">
        Sign in first, so the agents can work.{" "}
        <button type="button" onClick={p.onSignIn}>
          Sign in
        </button>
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
  return <p className="how">{HOW[p.mode]}</p>;
}
