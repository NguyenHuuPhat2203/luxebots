import { memo, type ReactNode, useState } from "react";
import type { Shots, SlipKind } from "../../../src/core/wire.ts";
import { projectUrl } from "../api.ts";
import { slipBrief } from "../slips.ts";
import Icon from "./Icon.tsx";

const isShots = (data: object): data is Shots =>
  "feature" in data && "shots" in data && Array.isArray(data.shots);

export const gateScreenshots = (gate: string | null, data?: object | null): Shots | null =>
  (gate === "done" || gate === "bugs") && data && isShots(data) ? data : null;

export function GateShots({ seen }: { seen: Shots }): ReactNode {
  return (
    <div className="ask-shots">
      {seen.shots.map((shot: Shots["shots"][number]): ReactNode => {
        const source = projectUrl(`/api/features/${seen.feature}/shots/${shot.name}`);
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

type GateRecordProps = {
  kind: SlipKind;
  gate: string | null;
  text: string;
  data?: object | null;
  id?: number;
};

function GateRecord({ kind, gate, text, data, id }: GateRecordProps): ReactNode {
  const [isOpen, setIsOpen] = useState(false);
  const screenshots = gateScreenshots(gate, data);
  return (
    <div className="receipt" data-row={id}>
      <button type="button" aria-expanded={isOpen} onClick={(): void => setIsOpen(!isOpen)}>
        <Icon name="file-pen" />
        {slipBrief({ kind, gate })}
        <Icon name="chevron-right" />
      </button>
      {isOpen && (
        <>
          <pre>{text}</pre>
          {screenshots && <GateShots seen={screenshots} />}
        </>
      )}
    </div>
  );
}

export default memo(GateRecord);
