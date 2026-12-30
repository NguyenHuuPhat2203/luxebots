import type { ReactNode } from "react";
import type { Shots } from "../../../src/core/wire.ts";
import { projectUrl } from "../api.ts";

const isShots = (data: object): data is Shots =>
  "feature" in data && "shots" in data && Array.isArray(data.shots);

export const gateScreenshots = (gate: string | null, data?: object | null): Shots | null =>
  (gate === "done" || gate === "bugs") && data && isShots(data) ? data : null;

type GateShotsProps = { screenshots: Shots };

export function GateShots({ screenshots }: GateShotsProps): ReactNode {
  return (
    <div className="ask-shots">
      {screenshots.shots.map((shot: Shots["shots"][number]): ReactNode => {
        const source = projectUrl(`/api/features/${screenshots.feature}/shots/${shot.name}`);
        return (
          <a
            key={shot.name}
            href={source}
            target="_blank"
            rel="noreferrer"
            title="Open the screenshot"
          >
            <img src={source} alt={shot.note || shot.name} loading="lazy" />
            <span>{shot.note || shot.name}</span>
          </a>
        );
      })}
    </div>
  );
}
