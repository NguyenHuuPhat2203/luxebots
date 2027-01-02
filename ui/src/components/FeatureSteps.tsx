import type { ReactNode } from "react";
import type { FeatureSummary } from "../../../src/core/wire.ts";
import {
  type ResearchStep,
  researchSteps,
  type StepState,
  stageOf,
  stepNames,
  stepState,
} from "../feature_stage.ts";
import Face from "./Face.tsx";
import Icon from "./Icon.tsx";

const STEP_FACE_PX: number = 32;
const STEP_CLASS: Record<StepState, string> = {
  past: "past",
  works: "works",
  waits: "waits",
  ahead: "",
};

type WayProps = { feature: FeatureSummary };

function ResearchRow({ step }: { step: ResearchStep }): ReactNode {
  const isCurrent = step.state === "works" || step.state === "waits";
  return (
    <li className={STEP_CLASS[step.state]} aria-current={isCurrent ? "step" : undefined}>
      <Icon name={step.state === "past" ? "circle-check" : "circle"} />
      <Face name={step.who} size={STEP_FACE_PX} />
      <span>
        <b>{step.name}</b>
        <small>{step.about}</small>
      </span>
    </li>
  );
}

export default function Way({ feature }: WayProps): ReactNode {
  const stage = stageOf(feature);
  if (stage.step === null) return null;
  if (feature.squad === "research") {
    return (
      <ol className="research-way" aria-label="Steps of the work">
        {researchSteps(feature).map(
          (step): ReactNode => (
            <ResearchRow key={step.name} step={step} />
          ),
        )}
      </ol>
    );
  }
  return (
    <ol className="way" aria-label="Steps of the work">
      {stepNames(feature).map((name: string, index: number) => (
        <li
          key={name}
          className={STEP_CLASS[stepState(index, stage)]}
          aria-current={index === stage.step ? "step" : undefined}
        >
          {name}
        </li>
      ))}
    </ol>
  );
}
