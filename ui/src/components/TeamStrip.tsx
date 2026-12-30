import { memo, type NamedExoticComponent, type ReactNode } from "react";
import type { Activity } from "../feed.ts";
import { CREW_NAMES } from "../types.ts";
import Avatar from "./Avatar.tsx";
import Icon from "./Icon.tsx";

const CHIP_AVATAR_PX: number = 22;

type ChipProps = { name: string; state: Activity[string] };

function TeamChip({ name, state }: ChipProps): ReactNode {
  return (
    <span className={`chip ${state}`}>
      <Avatar name={name} size={CHIP_AVATAR_PX} />
      {name}
      {state === "running" && <span className="dot" />}
      {state === "done" && (
        <span className="tick">
          <Icon name="check" />
        </span>
      )}
    </span>
  );
}

type TeamStripProps = { activity: Activity; leadBusy: boolean };

function TeamStrip({ activity, leadBusy }: TeamStripProps): ReactNode {
  const extraAgents = Object.keys(activity).filter((name) => !CREW_NAMES.includes(name));
  const others = [...CREW_NAMES, ...extraAgents];
  return (
    <div className="team">
      <TeamChip name="software-engineer" state={leadBusy ? "running" : "idle"} />
      {others.length > 0 && <span className="separator" />}
      {others.map(
        (name): ReactNode => (
          <TeamChip key={name} name={name} state={activity[name] ?? "idle"} />
        ),
      )}
    </div>
  );
}

const MemoizedTeamStrip: NamedExoticComponent<TeamStripProps> = memo(TeamStrip);
export default MemoizedTeamStrip;
