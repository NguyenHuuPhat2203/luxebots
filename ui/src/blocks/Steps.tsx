import { memo, type ReactNode, useState } from "react";
import { blockLooksSame, type FoldedCalls, sameReads, sameThought, stepsText } from "../blocks.ts";
import Icon from "../components/Icon.tsx";
import BlockView from "./BlockView.tsx";
import { useAnyExpanded } from "./expansion.tsx";
import { ReadGroupView } from "./ReadBlock.tsx";
import ThoughtView from "./Thought.tsx";

type Step = FoldedCalls["members"][number];

const keysOf = (steps: FoldedCalls): string[] =>
  steps.members.flatMap((step: Step) =>
    step.type === "reads" ? step.blocks.map((block) => block.key) : [step.key],
  );

function StepView({ step }: { step: Step }): ReactNode {
  if (step.type === "block") return <BlockView block={step} />;
  if (step.type === "thought") return <ThoughtView thought={step} />;
  return (
    <div className="block-wrap" data-row={step.blocks[0].row.id}>
      <ReadGroupView blocks={step.blocks} />
    </div>
  );
}

type StepsViewProps = { steps: FoldedCalls; live: boolean };

function StepsView({ steps, live: isLive }: StepsViewProps): ReactNode {
  const [chosenByHuman, setChosenByHuman] = useState<boolean | null>(null);
  const isOpenedOutside = useAnyExpanded(keysOf(steps));
  const open = chosenByHuman ?? isOpenedOutside;
  const stillShown = isLive ? steps.members.slice(-1) : [];
  const shown = open ? steps.members : stillShown;
  return (
    <div className="steps-line" data-row={steps.row}>
      <button type="button" aria-expanded={open} onClick={() => setChosenByHuman(!open)}>
        {stepsText(steps)}
        <Icon name="chevron-right" />
      </button>
      {shown.length > 0 && (
        <div className="steps-detail">
          {shown.map((step: Step) => (
            <StepView key={step.key} step={step} />
          ))}
        </div>
      )}
    </div>
  );
}

function sameStep(previous: Step, next: Step): boolean {
  if (previous.type === "block") {
    return next.type === "block" && previous.key === next.key && blockLooksSame(previous, next);
  }
  if (previous.type === "reads") {
    return next.type === "reads" && previous.key === next.key && sameReads(previous, next);
  }
  return next.type === "thought" && sameThought(previous, next);
}

const sameSteps = (previous: StepsViewProps, next: StepsViewProps): boolean =>
  previous.live === next.live &&
  previous.steps.members.length === next.steps.members.length &&
  previous.steps.members.every((step: Step, index: number) =>
    sameStep(step, next.steps.members[index]),
  );

export default memo(StepsView, sameSteps);
