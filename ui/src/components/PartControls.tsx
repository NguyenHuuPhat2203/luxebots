import { type ChangeEvent, type ReactNode, useState } from "react";
import type { FigureMark } from "../../../src/core/wire.ts";
import type { ChartSpec } from "../chart.ts";
import {
  axisNamed,
  axisTitle,
  drawnAs,
  withTraceHidden,
  isHidden,
  LOOKS,
  lookOf,
  markColour,
  markColoured,
  markText,
  markWritten,
  nameOf,
  type PlotlySeriesStyle,
  withAxisRange,
  recoloured,
  renamedTrace,
  withAxisScale,
  slice,
  titled,
  titleOf,
  unmarked,
} from "../chart_edits.ts";
import type { ChartPart } from "../chart_hit_test.ts";
import {
  added,
  edgesOf,
  type Flow,
  filled,
  fillOf,
  named,
  rewired,
  without,
} from "../mermaid_flowchart.ts";
import { ColourPicker, PartTextField, SegmentedChoice } from "./PartBox.tsx";

type PutFigure<T> = (next: T, group?: string) => void;

const SCALES: Record<"linear" | "log", string> = { linear: "Even scale", log: "Log scale" };
const AXIS_END_DIGITS: number = 6;

type ControlsProps = {
  spec: ChartSpec;
  put: PutFigure<ChartSpec>;
  onDone: () => void;
};
type ChartPartControlsProps = ControlsProps & { part: ChartPart };
type PartOfKind<Kind extends ChartPart["kind"]> = Extract<ChartPart, { kind: Kind }>;
type TraceProps = ControlsProps & { part: PartOfKind<"trace"> };

export function ChartPartControls(props: ChartPartControlsProps): ReactNode {
  const { spec, part, put, onDone } = props;
  if (part.kind === "title")
    return (
      <PartTextField
        label="Title"
        value={titleOf(spec)}
        onChange={(text: string): void => put(titled(spec, text), "title")}
        onDone={onDone}
      />
    );
  if (part.kind === "axis")
    return <AxisControls spec={spec} part={part} put={put} onDone={onDone} />;
  if (part.kind === "mark")
    return <MarkAtControls spec={spec} part={part} put={put} onDone={onDone} />;
  if (part.slice) return <SliceControls spec={spec} part={part} put={put} onDone={onDone} />;
  return <TraceControls spec={spec} part={part} put={put} onDone={onDone} />;
}

type AxisProps = ControlsProps & { part: PartOfKind<"axis"> };

function AxisControls({ spec, part, put, onDone }: AxisProps): ReactNode {
  const { axis, type, ends } = part;
  const current = spec.layout?.[axis] as { type?: string } | undefined;
  const isLog = (current?.type ?? type) === "log";
  return (
    <>
      <PartTextField
        label="Name of the axis"
        value={axisTitle(spec, axis)}
        onChange={(text: string): void => put(axisNamed(spec, axis, text), axis)}
        onDone={onDone}
      />
      {ends && (
        <>
          <AxisEnds spec={spec} axis={axis} isLog={isLog} ends={ends} put={put} />
          <SegmentedChoice
            label="Scale"
            options={SCALES}
            chosen={isLog ? "log" : "linear"}
            onPick={(value: "linear" | "log"): void => put(withAxisScale(spec, axis, value))}
          />
        </>
      )}
    </>
  );
}

type MarkAtProps = ControlsProps & { part: PartOfKind<"mark"> };

function MarkAtControls({ spec, part, put, onDone }: MarkAtProps): ReactNode {
  const { mark } = part;
  const text = markText(spec, mark);
  return (
    <>
      {text !== "" && (
        <PartTextField
          label="Words"
          value={text}
          onChange={(typed: string): void =>
            put(markWritten(spec, mark, typed === "" ? " " : typed), `mark ${mark.i}`)
          }
          onDone={onDone}
        />
      )}
      <ColourPicker
        colour={markColour(spec, mark)}
        onPick={(colour: string, undoGroup?: string): void =>
          put(markColoured(spec, mark, colour), undoGroup)
        }
      />
      <div className="part-row">
        <button
          type="button"
          className="part-delete"
          onClick={(): void => {
            put(unmarked(spec, mark));
            onDone();
          }}
        >
          Delete
        </button>
      </div>
    </>
  );
}

function SliceControls({ spec, part, put }: TraceProps): ReactNode {
  const { index: traceIndex } = part;
  if (!part.slice) return null;
  const { slot: sliceIndex, colours } = part.slice;
  const marker = spec.data[traceIndex].marker as { colors?: (string | null)[] } | undefined;
  const current = marker?.colors ?? colours;
  return (
    <ColourPicker
      colour={current[sliceIndex] ?? part.colour}
      onPick={(colour: string, undoGroup?: string): void =>
        put(slice(spec, traceIndex, sliceIndex, colour, colours), undoGroup)
      }
    />
  );
}

function TraceControls({ spec, part, put, onDone }: TraceProps): ReactNode {
  const { index: traceIndex } = part;
  const look = lookOf(spec, traceIndex);
  const marker = spec.data[traceIndex].marker as { color?: unknown } | undefined;
  const colour = typeof marker?.color === "string" ? marker.color : part.colour;
  return (
    <>
      <PartTextField
        label="Name"
        value={nameOf(spec, traceIndex)}
        takesFocus={false}
        onChange={(text: string): void =>
          put(renamedTrace(spec, traceIndex, text), `name ${traceIndex}`)
        }
        onDone={onDone}
      />
      {colour !== null && (
        <ColourPicker
          colour={colour}
          onPick={(picked: string, undoGroup?: string): void =>
            put(recoloured(spec, traceIndex, picked), undoGroup)
          }
        />
      )}
      {look !== null && (
        <SegmentedChoice
          label="Drawn as"
          options={LOOKS}
          chosen={look}
          onPick={(value: PlotlySeriesStyle): void => put(drawnAs(spec, traceIndex, value, colour))}
        />
      )}
      {spec.data.length > 1 && (
        <div className="part-row">
          <button
            type="button"
            onClick={(): void =>
              put(withTraceHidden(spec, traceIndex, !isHidden(spec, traceIndex)))
            }
          >
            {isHidden(spec, traceIndex) ? "Show it" : "Hide it"}
          </button>
        </div>
      )}
    </>
  );
}

type AxisEndsProps = {
  spec: ChartSpec;
  axis: string;
  isLog: boolean;
  ends: [number, number];
  put: PutFigure<ChartSpec>;
};

function AxisEnds({ spec, axis, isLog, ends, put }: AxisEndsProps): ReactNode {
  const [fieldRevision, setFieldRevision] = useState(0);
  const own = (spec.layout?.[axis] as { range?: number[] } | undefined)?.range;
  const current = own?.map((value) => (isLog ? 10 ** value : value)) ?? ends;
  const field = (side: 0 | 1): ReactNode => (
    <label>
      {side === 0 ? "From" : "To"}
      <input
        type="number"
        step="any"
        key={fieldRevision}
        defaultValue={Number(current[side].toPrecision(AXIS_END_DIGITS))}
        onChange={(event: ChangeEvent<HTMLInputElement>): void => {
          const value = event.target.valueAsNumber;
          if (!Number.isFinite(value) || value === current[1 - side]) return;
          if (isLog && value <= 0) return;
          const next: [number, number] = side === 0 ? [value, current[1]] : [current[0], value];
          put(withAxisRange(spec, axis, next, isLog), `${axis} ends`);
        }}
      />
    </label>
  );
  return (
    <div className="part-row">
      {field(0)}
      {field(1)}
      <button
        type="button"
        disabled={!own}
        onClick={(): void => {
          put(withAxisRange(spec, axis, null, isLog));
          setFieldRevision(fieldRevision + 1);
        }}
      >
        Automatic
      </button>
    </div>
  );
}

const PAPERS: Record<"Cream" | "Yellow" | "Green" | "Blue" | "Red", string> = {
  Cream: "#f3efe6",
  Yellow: "#fff2c6",
  Green: "#dcefe0",
  Blue: "#dcebfb",
  Red: "#fbe3dc",
};

export type FlowPart = { kind: "node"; id: string } | { kind: "edge"; i: number };

type FlowPartControlsProps = {
  flow: Flow;
  part: FlowPart;
  put: PutFigure<Flow>;
  onNew: (id: string) => void;
  onDone: () => void;
};

type NodeProps = Omit<FlowPartControlsProps, "part"> & { nodeId: string };

function NodeControls({ flow, nodeId, put, onNew, onDone }: NodeProps): ReactNode {
  const node = flow.nodes.get(nodeId);
  if (!node) return null;
  return (
    <>
      <PartTextField
        label="Words"
        value={node.text.replace(/<br\s*\/?>/g, "\n")}
        onChange={(text: string): void =>
          put(named(flow, nodeId, text === "" ? " " : text), `node ${nodeId}`)
        }
        onDone={onDone}
      />
      <ColourPicker
        palette={PAPERS}
        colour={fillOf(flow, nodeId) ?? PAPERS.Cream}
        onPick={(colour: string, undoGroup?: string): void =>
          put(filled(flow, nodeId, colour), undoGroup)
        }
      />
      <div className="part-row">
        <button
          type="button"
          onClick={(): void => {
            const { flow: next, id } = added(flow, nodeId, "New step");
            put(next, `node ${id}`);
            onNew(id);
          }}
        >
          Add a box after it
        </button>
        <button
          type="button"
          className="part-delete"
          onClick={(): void => {
            put(without(flow, nodeId));
            onDone();
          }}
        >
          Delete
        </button>
      </div>
    </>
  );
}

type EdgeProps = Pick<FlowPartControlsProps, "flow" | "put" | "onDone"> & { edgeIndex: number };

function EdgeControls({ flow, edgeIndex, put, onDone }: EdgeProps): ReactNode {
  const edge = edgesOf(flow)[edgeIndex];
  if (!edge) return null;
  return (
    <>
      <PartTextField
        label="Words on it"
        value={edge.text}
        onChange={(text: string): void =>
          put(rewired(flow, edgeIndex, { text }), `edge ${edgeIndex}`)
        }
        onDone={onDone}
      />
      <div className="part-row">
        <button
          type="button"
          onClick={(): void =>
            put(rewired(flow, edgeIndex, { from: edge.target, target: edge.from }))
          }
        >
          Turn it around
        </button>
        <button
          type="button"
          className="part-delete"
          onClick={(): void => {
            put(rewired(flow, edgeIndex, null));
            onDone();
          }}
        >
          Delete
        </button>
      </div>
    </>
  );
}

export function FlowPartControls(props: FlowPartControlsProps): ReactNode {
  const { flow, part, put, onNew, onDone } = props;
  if (part.kind === "edge")
    return <EdgeControls flow={flow} edgeIndex={part.i} put={put} onDone={onDone} />;
  return <NodeControls flow={flow} nodeId={part.id} put={put} onNew={onNew} onDone={onDone} />;
}

type MarkControlsProps = {
  marks: readonly FigureMark[];
  i: number;
  put: PutFigure<FigureMark[]>;
  onDone: () => void;
};

export function MarkControls({ marks, i: markIndex, put, onDone }: MarkControlsProps): ReactNode {
  const mark = marks[markIndex];
  if (!mark) return null;
  return (
    <>
      {mark.k === "text" && (
        <PartTextField
          label="Words"
          value={mark.t}
          onChange={(text: string): void =>
            put(
              marks.with(markIndex, { ...mark, t: text === "" ? " " : text }),
              `mark ${markIndex}`,
            )
          }
          onDone={onDone}
        />
      )}
      <ColourPicker
        colour={mark.c}
        onPick={(colour: string, undoGroup?: string): void =>
          put(marks.with(markIndex, { ...mark, c: colour }), undoGroup)
        }
      />
      <div className="part-row">
        <button
          type="button"
          className="part-delete"
          onClick={(): void => {
            put(marks.toSpliced(markIndex, 1));
            onDone();
          }}
        >
          Delete
        </button>
      </div>
    </>
  );
}
