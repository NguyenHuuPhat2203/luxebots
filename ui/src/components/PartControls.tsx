import { useState } from "react";
import type { FigureMark } from "../../../src/core/wire.ts";
import type { ChartSpec } from "../chart.ts";
import {
  axisNamed,
  axisTitle,
  drawnAs,
  hidden,
  isHidden,
  LOOKS,
  lookOf,
  markColour,
  markColoured,
  markText,
  markWritten,
  nameOf,
  ranged,
  recoloured,
  renamedTrace,
  scaled,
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
import { Choice, Colours, Words } from "./PartBox.tsx";

/** A change to a figure; with a `group`, it goes on with the change before it of the same one. */
type Put<T> = (next: T, group?: string) => void;

/** What can be changed of a part of a chart. Its numbers cannot: they are the data's. */
export function ChartPartControls(p: {
  spec: ChartSpec;
  part: ChartPart;
  put: Put<ChartSpec>;
  onDone: () => void;
}) {
  const { spec, part, put } = p;
  if (part.k === "title")
    return (
      <Words
        label="Title"
        value={titleOf(spec)}
        onChange={(t) => put(titled(spec, t), "title")}
        onDone={p.onDone}
      />
    );
  if (part.k === "axis") {
    const { axis, type, ends } = part;
    const now = spec.layout?.[axis] as { type?: string } | undefined;
    const log = (now?.type ?? type) === "log";
    return (
      <>
        <Words
          label="Name of the axis"
          value={axisTitle(spec, axis)}
          onChange={(t) => put(axisNamed(spec, axis, t), axis)}
          onDone={p.onDone}
        />
        {ends && (
          <>
            <Ends spec={spec} axis={axis} log={log} ends={ends} put={put} />
            <Choice
              label="Scale"
              of={{ linear: "Even scale", log: "Log scale" }}
              now={log ? "log" : "linear"}
              onPick={(v) => put(scaled(spec, axis, v))}
            />
          </>
        )}
      </>
    );
  }
  if (part.k === "mark") {
    const { mark } = part;
    const text = markText(spec, mark);
    return (
      <>
        {text !== "" && (
          <Words
            label="Words"
            value={text}
            onChange={(t) => put(markWritten(spec, mark, t === "" ? " " : t), `mark ${mark.i}`)}
            onDone={p.onDone}
          />
        )}
        <Colours
          now={markColour(spec, mark)}
          onPick={(c, going) => put(markColoured(spec, mark, c), going)}
        />
        <div className="part-row">
          <button
            type="button"
            className="part-delete"
            onClick={() => {
              put(unmarked(spec, mark));
              p.onDone();
            }}
          >
            Delete
          </button>
        </div>
      </>
    );
  }
  const { i } = part;
  if (part.slice) {
    const { n, colours } = part.slice;
    const now =
      (spec.data[i].marker as { colors?: (string | null)[] } | undefined)?.colors ?? colours;
    return (
      <Colours
        now={now[n] ?? part.colour}
        onPick={(c, going) => put(slice(spec, i, n, c, colours), going)}
      />
    );
  }
  const look = lookOf(spec, i);
  const own = (spec.data[i].marker as { color?: unknown } | undefined)?.color;
  const colour = typeof own === "string" ? own : part.colour;
  return (
    <>
      <Words
        label="Name"
        value={nameOf(spec, i)}
        auto={false}
        onChange={(t) => put(renamedTrace(spec, i, t), `name ${i}`)}
        onDone={p.onDone}
      />
      {colour !== null && (
        <Colours now={colour} onPick={(c, going) => put(recoloured(spec, i, c), going)} />
      )}
      {look !== null && (
        <Choice
          label="Drawn as"
          of={LOOKS}
          now={look}
          onPick={(v) => put(drawnAs(spec, i, v, colour))}
        />
      )}
      {spec.data.length > 1 && (
        <div className="part-row">
          <button type="button" onClick={() => put(hidden(spec, i, !isHidden(spec, i)))}>
            {isHidden(spec, i) ? "Show it" : "Hide it"}
          </button>
        </div>
      )}
    </>
  );
}

/** Where an axis starts and ends. */
function Ends(p: {
  spec: ChartSpec;
  axis: string;
  log: boolean;
  ends: [number, number];
  put: Put<ChartSpec>;
}) {
  const { spec, axis, log, put } = p;
  const [fresh, setFresh] = useState(0); // the fields are written again when the chart chooses
  const own = (spec.layout?.[axis] as { range?: number[] } | undefined)?.range;
  const ends = own?.map((v) => (log ? 10 ** v : v)) ?? p.ends;
  const end = (n: 0 | 1) => (
    <label>
      {n === 0 ? "From" : "To"}
      <input
        type="number"
        step="any"
        key={fresh}
        defaultValue={Number(ends[n].toPrecision(6))}
        onChange={(e) => {
          const v = e.target.valueAsNumber;
          if (!Number.isFinite(v) || v === ends[1 - n] || (log && v <= 0)) return;
          put(ranged(spec, axis, n === 0 ? [v, ends[1]] : [ends[0], v], log), `${axis} ends`);
        }}
      />
    </label>
  );
  return (
    <div className="part-row">
      {end(0)}
      {end(1)}
      <button
        type="button"
        disabled={!own}
        onClick={() => {
          put(ranged(spec, axis, null, log));
          setFresh(fresh + 1);
        }}
      >
        Automatic
      </button>
    </div>
  );
}

/** A box or an arrow of a flowchart. */
export type FlowPart = { k: "node"; id: string } | { k: "edge"; i: number };
const PAPERS = {
  Cream: "#f3efe6",
  Yellow: "#fff2c6",
  Green: "#dcefe0",
  Blue: "#dcebfb",
  Red: "#fbe3dc",
};

export function FlowPartControls(p: {
  flow: Flow;
  part: FlowPart;
  put: Put<Flow>;
  /** the new box, to be named */
  onNew: (id: string) => void;
  onDone: () => void;
}) {
  const { flow, part, put } = p;
  const gone = (next: Flow) => {
    put(next);
    p.onDone();
  };
  if (part.k === "node") {
    const node = flow.nodes.get(part.id);
    if (!node) return null;
    return (
      <>
        <Words
          label="Words"
          value={node.text.replace(/<br\s*\/?>/g, "\n")}
          onChange={(t) => put(named(flow, part.id, t === "" ? " " : t), `node ${part.id}`)}
          onDone={p.onDone}
        />
        <Colours
          of={PAPERS}
          now={fillOf(flow, part.id) ?? PAPERS.Cream}
          onPick={(c, going) => put(filled(flow, part.id, c), going)}
        />
        <div className="part-row">
          <button
            type="button"
            onClick={() => {
              const { flow: next, id } = added(flow, part.id, "New step");
              put(next, `node ${id}`); // its name goes with it
              p.onNew(id);
            }}
          >
            Add a box after it
          </button>
          <button
            type="button"
            className="part-delete"
            onClick={() => gone(without(flow, part.id))}
          >
            Delete
          </button>
        </div>
      </>
    );
  }
  const edge = edgesOf(flow)[part.i];
  if (!edge) return null;
  return (
    <>
      <Words
        label="Words on it"
        value={edge.text}
        onChange={(text) => put(rewired(flow, part.i, { text }), `edge ${part.i}`)}
        onDone={p.onDone}
      />
      <div className="part-row">
        <button
          type="button"
          onClick={() => put(rewired(flow, part.i, { from: edge.to, to: edge.from }))}
        >
          Turn it around
        </button>
        <button
          type="button"
          className="part-delete"
          onClick={() => gone(rewired(flow, part.i, null))}
        >
          Delete
        </button>
      </div>
    </>
  );
}

/** What was drawn on a picture. */
export function MarkControls(p: {
  marks: readonly FigureMark[];
  i: number;
  put: Put<FigureMark[]>;
  onDone: () => void;
}) {
  const m = p.marks[p.i];
  if (!m) return null;
  return (
    <>
      {m.k === "text" && (
        <Words
          label="Words"
          value={m.t}
          onChange={(t) => p.put(p.marks.with(p.i, { ...m, t: t === "" ? " " : t }), `mark ${p.i}`)}
          onDone={p.onDone}
        />
      )}
      <Colours now={m.c} onPick={(c, going) => p.put(p.marks.with(p.i, { ...m, c }), going)} />
      <div className="part-row">
        <button
          type="button"
          className="part-delete"
          onClick={() => {
            p.put(p.marks.toSpliced(p.i, 1));
            p.onDone();
          }}
        >
          Delete
        </button>
      </div>
    </>
  );
}
