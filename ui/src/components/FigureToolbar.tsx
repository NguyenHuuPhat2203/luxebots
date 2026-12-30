import type { ChangeEvent, ReactNode } from "react";
import type { FigureVersion } from "../../../src/core/wire.ts";
import type { Stack } from "../canvas_view.ts";
import { selects } from "../chart.ts";
import type { FigureTool } from "../figure_parts.ts";
import { type Pen, PENS } from "../picture_marks.ts";
import type { FigureContent } from "../useFigureContent.ts";
import type { FigureTools } from "../useFigureTools.ts";
import Icon, { type IconName } from "./Icon.tsx";

const PEN_ICONS: Record<Pen, IconName> = {
  text: "type",
  arrow: "move-up-right",
  rect: "square",
  oval: "circle",
  pen: "pencil",
};

export type FigureToolbarProps = {
  figure: FigureVersion;
  stack: Stack;
  others: readonly Stack[];
  titles: Readonly<Record<string, string>>;
  content: FigureContent;
  tools: FigureTools;
  compared: string;
  isComparing: boolean;
  onCompare: (url: string) => void;
  onOpen: (url: string) => void;
};

type ToolButtonProps = {
  icon: IconName;
  title: string;
  isPressed: boolean;
  onPress: () => void;
};

function ToolButton({ icon, title, isPressed, onPress }: ToolButtonProps): ReactNode {
  return (
    <button
      type="button"
      className="icon-button"
      title={title}
      aria-label={title}
      aria-pressed={isPressed}
      onClick={onPress}
    >
      <Icon name={icon} />
    </button>
  );
}

type HistoryButtonProps = {
  icon: IconName;
  title: string;
  step: (() => void) | null;
  closePart: () => void;
};

function HistoryButton({ icon, title, step, closePart }: HistoryButtonProps): ReactNode {
  return (
    <button
      type="button"
      className="icon-button"
      title={title}
      aria-label={title}
      disabled={step === null}
      onClick={(): void => {
        closePart();
        step?.();
      }}
    >
      <Icon name={icon} />
    </button>
  );
}

type ToolsProps = Pick<FigureToolbarProps, "figure" | "content" | "tools">;

function Tools({ figure, content, tools }: ToolsProps): ReactNode {
  const { isEditable, spec, flow, edits } = content;
  const toolButton = (tool: FigureTool, icon: IconName, title: string): ReactNode => (
    <ToolButton
      key={tool}
      icon={icon}
      title={title}
      isPressed={tools.tool === tool}
      onPress={(): void => tools.pick(tool)}
    />
  );
  const closePart = (): void => tools.setOpenPart(null);
  return (
    <div className="canvas-tools" role="toolbar" aria-label="Tools">
      {isEditable &&
        figure.kind !== "diagram" &&
        (Object.keys(PENS) as Pen[]).map((pen) => toolButton(pen, PEN_ICONS[pen], PENS[pen]))}
      {spec &&
        selects(spec) &&
        toolButton("area", "square-dashed-mouse-pointer", "Pick the points of an area")}
      {flow && toolButton("box", "square-plus", "Add a box")}
      {flow && toolButton("join", "spline", "Join two boxes with an arrow")}
      {isEditable && figure.kind === "diagram" && (
        <ToolButton
          icon="code-xml"
          title="Change it as text"
          isPressed={tools.isAsText}
          onPress={tools.toggleAsText}
        />
      )}
      {(edits.undo || edits.redo) && (
        <>
          <i />
          <HistoryButton
            icon="undo-2"
            title="Undo (Ctrl+Z)"
            step={edits.undo}
            closePart={closePart}
          />
          <HistoryButton
            icon="redo-2"
            title="Redo (Ctrl+Y)"
            step={edits.redo}
            closePart={closePart}
          />
        </>
      )}
    </div>
  );
}

type VersionsProps = Pick<FigureToolbarProps, "figure" | "stack" | "onOpen">;

function Versions({ figure, stack, onOpen }: VersionsProps): ReactNode {
  return (
    <fieldset className="segmented" aria-label="Version">
      {stack.versions.map((version, index) => (
        <label
          key={version.url + version.id}
          title={version.hand === null ? undefined : "Changed by you"}
        >
          <input
            type="radio"
            name="canvas-version"
            checked={version === figure}
            onChange={(): void => onOpen(version.url)}
          />
          v{index + 1}
        </label>
      ))}
    </fieldset>
  );
}

type CompareProps = Pick<
  FigureToolbarProps,
  "figure" | "stack" | "others" | "titles" | "compared" | "isComparing" | "onCompare"
>;

function Compare({
  figure,
  stack,
  others,
  titles,
  compared,
  isComparing,
  onCompare,
}: CompareProps): ReactNode {
  return (
    <select
      aria-label="Compare with"
      value={isComparing ? compared : ""}
      onChange={(event: ChangeEvent<HTMLSelectElement>): void => onCompare(event.target.value)}
    >
      <option value="">Compare with…</option>
      {stack.versions.map(
        (version, index) =>
          version !== figure && (
            <option key={version.url + version.id} value={version.url}>
              Version {index + 1}
            </option>
          ),
      )}
      {others.map((other) => (
        <option key={other.key} value={other.last.url}>
          {[other.last.title, titles[other.last.chat ?? ""]].filter(Boolean).join(" · ")}
        </option>
      ))}
    </select>
  );
}

export function FigureToolbar(props: FigureToolbarProps): ReactNode {
  const { figure, stack, others, content, tools, onOpen } = props;
  const { isEditable, spec } = content;
  return (
    <div className="canvas-bar">
      {(isEditable || (spec && selects(spec))) && (
        <Tools figure={figure} content={content} tools={tools} />
      )}
      {stack.versions.length > 1 && <Versions figure={figure} stack={stack} onOpen={onOpen} />}
      {(stack.versions.length > 1 || others.length > 0) && <Compare {...props} />}
    </div>
  );
}
