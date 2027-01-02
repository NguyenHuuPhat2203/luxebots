import type { ChangeEvent, Dispatch, ReactNode, RefObject, SetStateAction } from "react";
import type { FigureVersion } from "../../../src/core/wire.ts";
import type { FigureNote, Look, Spot } from "../canvas_view.ts";
import type { Picked, Pin, ChartSpec } from "../chart.ts";
import { useDrawn } from "../mermaid.ts";
import type { FigureContent } from "../useFigureContent.ts";
import type { FigureNotes } from "../useFigureNotes.ts";
import type { FigureTools } from "../useFigureTools.ts";
import type { StageEdits } from "../useStageEdit.ts";
import Chart, { useChartSpec } from "./Chart.tsx";
import { FigurePartBox } from "./FigurePartBox.tsx";
import Stage from "./MarkedPicture.tsx";
import type { ChartEdit } from "../chart_drawing.ts";

export type FigureStagesProps = {
  figure: FigureVersion;
  content: FigureContent;
  tools: FigureTools;
  notes: FigureNotes;
  edits: StageEdits;
  look: Look;
  setLook: Dispatch<SetStateAction<Look>>;
  fit: number;
  root: RefObject<HTMLDivElement | null>;
  compared: FigureVersion | undefined;
  onFix: (refusal: string) => void;
  onSend: (note: FigureNote) => void;
  onKeep: (note: FigureNote) => void;
};

type ChartStageProps = {
  figure: FigureVersion;
  spec: ChartSpec | null;
  refusal: string;
  tool: "zoom" | "select";
  pins?: readonly (Pin | null)[];
  fit?: number;
  onPick?: (picked: Picked) => void;
  edit?: ChartEdit;
};

function ChartStage({ figure, spec, refusal, ...rest }: ChartStageProps): ReactNode {
  return (
    <div className="canvas-stage with-chart">
      {spec ? (
        <Chart title={figure.title} spec={spec} {...rest} />
      ) : (
        <p role="status">{refusal || "Loading…"}</p>
      )}
    </div>
  );
}

type ComparedProps = {
  figure: FigureVersion;
  look: Look;
  setLook: Dispatch<SetStateAction<Look>>;
};

function Compared({ figure, look, setLook }: ComparedProps): ReactNode {
  const chart = useChartSpec(figure.kind === "chart" ? figure.url : null, {
    isFromCanvas: true,
  });
  const diagram = useDrawn(figure.kind === "diagram" ? figure.url : null);
  if (figure.kind === "chart")
    return <ChartStage figure={figure} spec={chart.spec} refusal={chart.why} tool="zoom" />;
  return (
    <Stage
      figure={figure}
      source={figure.kind === "image" ? figure.url : diagram.src}
      why={diagram.why}
      look={look}
      setLook={setLook}
      notes={[]}
      onSpot={null}
      zoomOn={null}
    />
  );
}

function DiagramText({ content }: { content: FigureContent }): ReactNode {
  const { words, drawing, edits } = content;
  if (words === null) return null;
  return (
    <div className="canvas-words">
      <textarea
        aria-label="The diagram as text"
        spellCheck={false}
        value={words}
        onChange={(event: ChangeEvent<HTMLTextAreaElement>): void =>
          edits.put(event.target.value, "text")
        }
      />
      {drawing.why && <pre role="alert">{drawing.why}</pre>}
    </div>
  );
}

function MainStage({
  figure,
  content,
  tools,
  notes,
  edits,
  look,
  setLook,
  fit,
  root,
  onFix,
}: FigureStagesProps): ReactNode {
  if (figure.kind === "chart")
    return (
      <ChartStage
        figure={figure}
        spec={content.spec}
        refusal={content.chartRefusal}
        tool={tools.tool === "area" ? "select" : "zoom"}
        pins={notes.pins}
        fit={fit}
        onPick={notes.onPick}
        edit={edits.chartEdit}
      />
    );
  const add = (spot: Spot): void => notes.add(spot);
  return (
    <Stage
      figure={figure}
      source={content.src}
      why={content.drawing.why || content.sourceRefusal}
      look={look}
      setLook={setLook}
      notes={notes.notes}
      onSpot={add}
      zoomOn={root}
      edit={edits.stageEdit}
      onFix={onFix}
    />
  );
}

export function FigureStages(props: FigureStagesProps): ReactNode {
  const { content, tools, edits, compared, look, setLook, root, onSend, onKeep } = props;
  return (
    <div className="canvas-stages">
      {tools.isAsText && <DiagramText content={content} />}
      <MainStage {...props} />
      {compared && <Compared figure={compared} look={look} setLook={setLook} />}
      {tools.openPart && (
        <FigurePartBox
          open={tools.openPart}
          content={content}
          setOpenPart={tools.setOpenPart}
          putFlow={edits.putFlow}
          root={root}
          onSend={onSend}
          onKeep={onKeep}
        />
      )}
    </div>
  );
}
