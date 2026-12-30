import { memo } from "react";
import Avatar from "./Avatar";
import type { Activity } from "../feed";
import Icon from "./Icon";
import { CREW_NAMES } from "../types";

/** Lobby header: the developer, its crew, and any custom agent seen this session;
 *  lit while a subagent run is in flight. */
function TeamStrip(p: { activity: Activity; leadBusy: boolean }) {
  const chip = (name: string, state: "idle" | "running" | "done") => (
    <span key={name} className={`chip ${state}`}>
      <Avatar name={name} size={22} />
      {name}
      {state === "running" && <span className="dot" />}
      {state === "done" && (
        <span className="tick">
          <Icon name="check" />
        </span>
      )}
    </span>
  );
  const others = [...CREW_NAMES, ...Object.keys(p.activity).filter((n) => !CREW_NAMES.includes(n))];
  return (
    <div className="team">
      {chip("software-engineer", p.leadBusy ? "running" : "idle")}
      {others.length > 0 && <span className="sep" />}
      {others.map((n) => chip(n, p.activity[n] ?? "idle"))}
    </div>
  );
}
export default memo(TeamStrip);
