import type { Dispatch, ReactNode, RefObject, SetStateAction } from "react";
import type { FigureNote, Spot } from "../canvas_view.ts";
import type { Sides } from "../chart_hit_test.ts";
import { describePart, type OpenPart } from "../figure_parts.ts";
import type { FigureContent } from "../useFigureContent.ts";
import type { StageEdits } from "../useStageEdit.ts";
import PartBox from "./PartBox.tsx";
import { ChartPartControls, FlowPartControls, MarkControls } from "./PartControls.tsx";

const clampShare = (value: number): number => Math.min(1, Math.max(0, value));

function spotOf(root: Element | null, sides: Sides): Spot | null {
  const bounds = root?.querySelector(".canvas-stage > img")?.getBoundingClientRect();
  if (!bounds || bounds.width === 0) return null;
  return {
    x: clampShare(((sides.left + sides.right) / 2 - bounds.left) / bounds.width),
    y: clampShare(((sides.top + sides.bottom) / 2 - bounds.top) / bounds.height),
  };
}

type FigurePartBoxProps = {
  open: OpenPart;
  content: FigureContent;
  setOpenPart: Dispatch<SetStateAction<OpenPart | null>>;
  putFlow: StageEdits["putFlow"];
  root: RefObject<HTMLDivElement | null>;
  onSend: (note: FigureNote) => void;
  onKeep: (note: FigureNote) => void;
};

type PartControlsProps = Pick<FigurePartBoxProps, "open" | "content" | "setOpenPart" | "putFlow">;

function Controls({ open, content, setOpenPart, putFlow }: PartControlsProps): ReactNode {
  const { spec, marks, flow, edits } = content;
  const close = (): void => setOpenPart(null);
  if (open.kind === "chart")
    return (
      spec && <ChartPartControls spec={spec} part={open.part} put={edits.put} onDone={close} />
    );
  if (open.kind === "drawn")
    return <MarkControls marks={marks} i={open.i} put={edits.put} onDone={close} />;
  return (
    flow && (
      <FlowPartControls
        key={JSON.stringify(open.part)}
        flow={flow}
        part={open.part}
        put={putFlow}
        onNew={(id: string): void => setOpenPart({ ...open, part: { kind: "node", id } })}
        onDone={close}
      />
    )
  );
}

export function FigurePartBox(props: FigurePartBoxProps): ReactNode {
  const { open, content, setOpenPart, root, onSend, onKeep } = props;
  const describe = (): ReturnType<typeof describePart> =>
    describePart(open, {
      spec: content.spec,
      marks: content.marks,
      flow: content.flow,
      spot: open.kind === "chart" ? null : spotOf(root.current, open.sides),
    });
  const noteOf = (text: string): FigureNote => {
    const { spot, ...what } = describe();
    setOpenPart(null);
    return { id: crypto.randomUUID(), spot, pick: what, text };
  };
  return (
    <PartBox
      label={describe().label}
      partSides={open.sides}
      onClose={(): void => setOpenPart(null)}
      onSend={(text: string): void => onSend(noteOf(text))}
      onKeep={(text: string): void => onKeep(noteOf(text))}
    >
      <Controls {...props} />
    </PartBox>
  );
}
