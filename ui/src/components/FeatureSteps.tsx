import type { ReactNode } from "react";
import type { FeatureSummary } from "../../../src/core/wire.ts";
import { stageOf, WAY } from "../feature_stage.ts";

type WayProps = { feature: FeatureSummary };

function stepClass(index: number, current: number, isWorking: boolean | undefined): string {
  if (index < current) return "past";
  if (index > current) return "";
  return isWorking ? "works" : "waits";
}

export default function Way({ feature }: WayProps): ReactNode {
  const { step: current, works: isWorking } = stageOf(feature);
  if (current === null) return null;
  return (
    <ol className="way" aria-label="Steps of the work">
      {WAY.map((step: string, index: number) => (
        <li
          key={step}
          className={stepClass(index, current, isWorking)}
          aria-current={index === current ? "step" : undefined}
        >
          {step}
        </li>
      ))}
    </ol>
  );
}
