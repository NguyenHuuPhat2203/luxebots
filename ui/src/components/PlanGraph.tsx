import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { roleName } from "../format.ts";
import {
  arrowCurve,
  BOX_HEIGHT_PX,
  BOX_WIDTH_PX,
  type Curve,
  canvasSize,
  cornerOf,
  outletOf,
  type Point,
  type Size,
  turnPath,
} from "../plan_geometry.ts";
import { type Layout, type Link, layoutOf, linksOf, type TurnPair } from "../plan_graph.ts";
import Face from "./Face.tsx";
import Icon, { type IconName } from "./Icon.tsx";
import "../styles/plan.css";

const FACE_PX = 32;

export type GraphTask = {
  id: string;
  role: string;
  text: string;
  dependsOn: readonly string[];
  status?: "pending" | "running" | "gate" | "done";
};

type Linking = {
  canLink: (link: Link) => boolean;
  onLink: (link: Link) => void;
  onUnlink: (link: Link) => void;
};

export type PlanGraphProps = {
  tasks: readonly GraphTask[];
  turns?: readonly TurnPair[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  linking?: Linking;
};

const STATUS_MARKS: Record<NonNullable<GraphTask["status"]>, { icon: IconName; label: string }> = {
  pending: { icon: "clock", label: "Not started" },
  running: { icon: "loader-circle", label: "Working" },
  gate: { icon: "hourglass", label: "Waiting for you" },
  done: { icon: "circle-check", label: "Finished" },
};

type Drag = { from: string; pointer: Point; over: string | null };

type Arrow = Link & { key: string; curve: Curve };

function arrowsOf(tasks: readonly GraphTask[], layout: Layout): Arrow[] {
  return linksOf(tasks).flatMap((link: Link): Arrow[] => {
    const source = layout.places.get(link.from);
    const target = layout.places.get(link.to);
    if (!source || !target) return [];
    const curve = arrowCurve({ from: source, to: target });
    return [{ ...link, key: JSON.stringify([link.from, link.to]), curve }];
  });
}

type TurnLinesProps = { turns: readonly TurnPair[]; layout: Layout };

function TurnLines({ turns, layout }: TurnLinesProps): ReactNode {
  return turns.map(({ first, second, file }: TurnPair) => {
    const source = layout.places.get(first);
    const target = layout.places.get(second);
    if (!source || !target || file === null) return null;
    const path = turnPath({ from: source, to: target });
    return (
      <g key={JSON.stringify([first, second])} className="plan-turn">
        <title>{`${first} and ${second} take turns: both change ${file}`}</title>
        <path className="plan-hit" d={path} />
        <path className="plan-line" d={path} />
      </g>
    );
  });
}

type BoxProps = {
  task: GraphTask;
  corner: Point;
  isSelected: boolean;
  isDimmed: boolean;
  isTarget: boolean;
  onPress: () => void;
  children: ReactNode;
};

function TaskBox(properties: BoxProps): ReactNode {
  const { task, corner, isSelected, isDimmed, isTarget, onPress, children } = properties;
  const mark = task.status && STATUS_MARKS[task.status];
  const classes = ["plan-node", task.status, isDimmed && "dimmed", isTarget && "target"];
  const name = [task.id, roleName(task.role), mark?.label, task.text].filter(Boolean).join(", ");
  return (
    <div
      className={classes.filter(Boolean).join(" ")}
      style={{ left: corner.x, top: corner.y, width: BOX_WIDTH_PX, height: BOX_HEIGHT_PX }}
      data-plan-task={task.id}
    >
      <button
        type="button"
        className="plan-box"
        aria-pressed={isSelected}
        aria-label={name}
        title={task.text}
        onClick={onPress}
      >
        <Face name={task.role} size={FACE_PX} />
        <span className="plan-box-words">
          <span className="plan-box-head">
            <b>{task.id}</b>
            <small>{roleName(task.role)}</small>
            {mark && <Icon name={mark.icon} />}
          </span>
          <span className="plan-box-text">{task.text}</span>
        </span>
      </button>
      {children}
    </div>
  );
}

type WiresProps = {
  size: Size;
  layout: Layout;
  turns: readonly TurnPair[];
  arrows: readonly Arrow[];
  picked: string | null;
  onPick: ((key: string) => void) | undefined;
  drag: Drag | null;
};

function Wires({ size, layout, turns, arrows, picked, onPick, drag }: WiresProps): ReactNode {
  const dragStart = drag && layout.places.get(drag.from);
  return (
    <svg width={size.width} height={size.height}>
      <title>Task graph</title>
      <TurnLines turns={turns} layout={layout} />
      {arrows.map(({ key, curve }: Arrow) => (
        <g key={key} className={`plan-arrow${picked === key ? " picked" : ""}`}>
          <path className="plan-line" d={curve.path} />
          <path className="plan-head" d={`M${curve.end.x} ${curve.end.y}l-8 -5v10z`} />
          {onPick && (
            <path className="plan-hit" d={curve.path} onPointerUp={(): void => onPick(key)} />
          )}
        </g>
      ))}
      {drag && dragStart && (
        <line
          className="plan-pull"
          x1={outletOf(dragStart).x}
          y1={outletOf(dragStart).y}
          x2={drag.pointer.x}
          y2={drag.pointer.y}
        />
      )}
    </svg>
  );
}

type LinkHandleProps = {
  id: string;
  onStart: (event: PointerEvent<HTMLButtonElement>) => void;
  onMove: (event: PointerEvent) => void;
  onDrop: (event: PointerEvent) => void;
  onCancel: () => void;
};

function LinkHandle({ id, onStart, onMove, onDrop, onCancel }: LinkHandleProps): ReactNode {
  return (
    <button
      type="button"
      tabIndex={-1}
      className="plan-handle"
      aria-label={`Link ${id} to a task that runs after it`}
      title="Drag to a task that runs after this one"
      onPointerDown={onStart}
      onPointerMove={onMove}
      onPointerUp={onDrop}
      onPointerCancel={onCancel}
    >
      <Icon name="chevron-right" />
    </button>
  );
}

type UnlinkButtonProps = {
  arrow: Arrow;
  isPicked: boolean;
  onPick: (key: string | null) => void;
  onRemove: (link: Link) => void;
};

function UnlinkButton({ arrow, isPicked, onPick, onRemove }: UnlinkButtonProps): ReactNode {
  const name = `${arrow.from} before ${arrow.to}`;
  return (
    <button
      type="button"
      className={`plan-unlink${isPicked ? " picked" : ""}`}
      style={{ left: arrow.curve.middle.x, top: arrow.curve.middle.y }}
      aria-label={isPicked ? `Remove ${name}` : name}
      title={isPicked ? "Remove this link" : name}
      onClick={(): void => (isPicked ? onRemove(arrow) : onPick(arrow.key))}
      onBlur={(): void => onPick(null)}
      onKeyDown={(event: KeyboardEvent<HTMLButtonElement>): void => {
        if (event.key !== "Escape" || !isPicked) return;
        event.stopPropagation();
        onPick(null);
      }}
    >
      {isPicked && <Icon name="x" />}
    </button>
  );
}

export default function PlanGraph(properties: PlanGraphProps): ReactNode {
  const { tasks, turns = [], selected, onSelect, linking } = properties;
  const [drag, setDrag] = useState<Drag | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const layout = layoutOf(tasks);
  const size = canvasSize(layout);
  const arrows = arrowsOf(tasks, layout);
  const isDragging = drag !== null;

  useEffect(() => {
    if (!isDragging) return;
    const cancelOnEscape = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setDrag(null);
    };
    window.addEventListener("keydown", cancelOnEscape, true);
    return (): void => window.removeEventListener("keydown", cancelOnEscape, true);
  }, [isDragging]);

  const dragAt = (from: string, event: PointerEvent): Drag => {
    const canvas = canvasRef.current;
    const bounds = canvas?.getBoundingClientRect();
    const node = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>("[data-plan-task]");
    return {
      from,
      pointer: {
        x: event.clientX - (bounds?.left ?? 0),
        y: event.clientY - (bounds?.top ?? 0),
      },
      over: node && canvas?.contains(node) ? (node.dataset.planTask ?? null) : null,
    };
  };

  const drop = (event: PointerEvent): void => {
    if (!drag || !linking) return;
    const { from, over } = dragAt(drag.from, event);
    setDrag(null);
    if (over !== null && linking.canLink({ from, to: over })) linking.onLink({ from, to: over });
  };

  const remove = (link: Link): void => {
    setPicked(null);
    linking?.onUnlink({ from: link.from, to: link.to });
    canvasRef.current
      ?.querySelector<HTMLElement>(`[data-plan-task="${CSS.escape(link.to)}"] > .plan-box`)
      ?.focus();
  };

  return (
    <div className="plan plan-graph">
      <div className={`plan-canvas${isDragging ? " dragging" : ""}`} ref={canvasRef} style={size}>
        <Wires
          size={size}
          layout={layout}
          turns={turns}
          arrows={arrows}
          picked={picked}
          onPick={linking && setPicked}
          drag={drag}
        />
        {tasks.map((task: GraphTask) => {
          const place = layout.places.get(task.id);
          if (!place) return null;
          const canDrop = !drag || !linking || linking.canLink({ from: drag.from, to: task.id });
          return (
            <TaskBox
              key={task.id}
              task={task}
              corner={cornerOf(place)}
              isSelected={selected === task.id}
              isDimmed={!canDrop && drag?.from !== task.id}
              isTarget={canDrop && drag?.over === task.id}
              onPress={(): void => {
                setPicked(null);
                onSelect(selected === task.id ? null : task.id);
              }}
            >
              {linking && (
                <LinkHandle
                  id={task.id}
                  onStart={(event: PointerEvent<HTMLButtonElement>): void => {
                    if (event.button !== 0) return;
                    event.preventDefault();
                    event.currentTarget.setPointerCapture(event.pointerId);
                    setPicked(null);
                    setDrag(dragAt(task.id, event));
                  }}
                  onMove={(event: PointerEvent): void => {
                    if (drag) setDrag(dragAt(drag.from, event));
                  }}
                  onDrop={drop}
                  onCancel={(): void => setDrag(null)}
                />
              )}
            </TaskBox>
          );
        })}
        {linking &&
          arrows.map((arrow: Arrow) => (
            <UnlinkButton
              key={arrow.key}
              arrow={arrow}
              isPicked={picked === arrow.key}
              onPick={setPicked}
              onRemove={remove}
            />
          ))}
      </div>
    </div>
  );
}
