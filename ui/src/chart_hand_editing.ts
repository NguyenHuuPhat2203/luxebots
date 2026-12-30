import type { RefObject } from "react";
import type { ChartSpec } from "./chart.ts";
import type { ChartEdit } from "./chart_drawing.ts";
import { type Frame, legendAt, markMoved, withMark, type PixelPoint } from "./chart_edits.ts";
import { type Drawn, frameAt, frameOf, type Hit, partAt } from "./chart_hit_test.ts";
import type { Pen } from "./picture_marks.ts";

type PointerHold = {
  from: PixelPoint;
  spec: ChartSpec;
  hit: Hit | null;
  pen: Pen | null;
  line: PixelPoint[];
  frame: Frame | null;
  group: string;
  moved: boolean;
  legendStart?: PixelPoint;
};

const PEN_SLOP_PX = 6;
const GRAB_SLOP_PX = 4;
const OUTLINE_PADDING_X_PX = 5;
const OUTLINE_PADDING_Y_PX = 3;
const TEXT_BOX_WIDTH_PX = 40;
const TEXT_BOX_HALF_HEIGHT_PX = 10;

let holdCount = 0;

export type ChartHandEditingDependencies = {
  element: Drawn;
  box: HTMLElement;
  outline: RefObject<HTMLElement | null>;
  spec: RefObject<ChartSpec>;
  edit: RefObject<ChartEdit | undefined>;
};

export class ChartHandEditing {
  private readonly dependencies: ChartHandEditingDependencies;
  private hold: PointerHold | null = null;
  private frameRequest = 0;

  constructor(dependencies: ChartHandEditingDependencies) {
    this.dependencies = dependencies;
  }

  listen(): () => void {
    const { box } = this.dependencies;
    box.addEventListener("pointerdown", this.press, true);
    box.addEventListener("pointermove", this.drag, true);
    box.addEventListener("pointerup", this.release, true);
    box.addEventListener("pointercancel", this.cancel);
    box.addEventListener("pointerleave", this.leave);
    return (): void => {
      cancelAnimationFrame(this.frameRequest);
      box.removeEventListener("pointerdown", this.press, true);
      box.removeEventListener("pointermove", this.drag, true);
      box.removeEventListener("pointerup", this.release, true);
      box.removeEventListener("pointercancel", this.cancel);
      box.removeEventListener("pointerleave", this.leave);
    };
  }

  private inside(point: PixelPoint): PixelPoint {
    const bounds = this.dependencies.element.getBoundingClientRect();
    return { x: point.x - bounds.left, y: point.y - bounds.top };
  }

  private partUnder(event: PointerEvent): Hit | null {
    const { element, spec } = this.dependencies;
    return partAt(element, spec.current, { x: event.clientX, y: event.clientY });
  }

  private legendCorner(): PixelPoint | null {
    const bounds = this.dependencies.element.querySelector(".legend")?.getBoundingClientRect();
    return bounds ? this.inside({ x: bounds.left, y: bounds.top }) : null;
  }

  private outlineHit(hit: Hit | null): void {
    const { box, outline } = this.dependencies;
    const element = outline.current;
    if (!element) return;
    box.toggleAttribute("data-hit", hit !== null);
    element.hidden = hit?.part == null || hit.part.kind === "mark";
    if (element.hidden || !hit) return;
    const topLeft = this.inside({ x: hit.sides.left, y: hit.sides.top });
    const bottomRight = this.inside({ x: hit.sides.right, y: hit.sides.bottom });
    Object.assign(element.style, {
      left: `${topLeft.x - OUTLINE_PADDING_X_PX}px`,
      top: `${topLeft.y - OUTLINE_PADDING_Y_PX}px`,
      width: `${bottomRight.x - topLeft.x + 2 * OUTLINE_PADDING_X_PX}px`,
      height: `${bottomRight.y - topLeft.y + 2 * OUTLINE_PADDING_Y_PX}px`,
    });
  }

  private holdAt(event: PointerEvent, pen: Pen | null, hit: Hit | null): PointerHold {
    const { element, spec } = this.dependencies;
    const from = this.inside({ x: event.clientX, y: event.clientY });
    const mark = hit?.part?.kind === "mark" ? hit.part.mark : null;
    let frame: Frame | null = null;
    if (pen) frame = frameAt(element, from);
    else if (mark) frame = frameOf(element, mark);
    return {
      from,
      spec: spec.current,
      hit,
      pen,
      line: [from],
      frame,
      group: `hold ${++holdCount}`,
      moved: false,
    };
  }

  private readonly press = (event: PointerEvent): void => {
    const edit = this.dependencies.edit.current;
    if (event.button !== 0 || !edit) return;
    const hit = edit.pen ? null : this.partUnder(event);
    if (!edit.pen && !hit) return;
    this.swallowForPlotly(event);
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    this.dependencies.box.setPointerCapture(event.pointerId);
    this.hold = this.holdAt(event, edit.pen, hit);
  };

  private swallowForPlotly(event: PointerEvent): void {
    event.stopPropagation();
    event.preventDefault();
  }

  private readonly drag = (event: PointerEvent): void => {
    const { hold } = this;
    if (!hold) {
      const isFree = event.buttons === 0 && !this.dependencies.edit.current?.pen;
      this.outlineHit(isFree ? this.partUnder(event) : null);
      return;
    }
    const point = this.inside({ x: event.clientX, y: event.clientY });
    const travelled = Math.hypot(point.x - hold.from.x, point.y - hold.from.y);
    if (!hold.moved && travelled < (hold.pen ? PEN_SLOP_PX : GRAB_SLOP_PX)) return;
    hold.moved = true;
    if (hold.pen === "text") return;
    if (hold.pen === "pen") hold.line.push(point);
    else hold.line = [hold.from, point];
    this.frameRequest ||= requestAnimationFrame(() => {
      this.frameRequest = 0;
      this.change(hold);
    });
  };

  private change(hold: PointerHold): void {
    const point = hold.line[hold.line.length - 1];
    const moved = { x: point.x - hold.from.x, y: point.y - hold.from.y };
    const show = (spec: ChartSpec): void =>
      this.dependencies.edit.current?.onSpec(spec, hold.group);
    if (hold.pen) {
      if (hold.frame) show(withMark(hold.spec, hold.pen, hold.line, hold.frame).spec);
      return;
    }
    if (hold.hit?.moves === "legend") this.moveLegend(hold, moved, show);
    else if (hold.hit?.part?.kind === "mark" && hold.frame)
      show(markMoved(hold.spec, hold.hit.part.mark, moved, hold.frame));
  }

  private moveLegend(hold: PointerHold, moved: PixelPoint, show: (spec: ChartSpec) => void): void {
    const area = this.dependencies.element._fullLayout?._size;
    hold.legendStart ??= this.legendCorner() ?? hold.from;
    const start = hold.legendStart;
    if (!area) return;
    const x = (start.x + moved.x - area.l) / area.w;
    const y = 1 - (start.y + moved.y - area.t) / area.h;
    show(legendAt(hold.spec, x, y));
  }

  private readonly release = (event: PointerEvent): void => {
    const { hold } = this;
    this.hold = null;
    const edit = this.dependencies.edit.current;
    if (!hold || !edit) return;
    if (this.frameRequest) {
      cancelAnimationFrame(this.frameRequest);
      this.frameRequest = 0;
      this.change(hold);
    }
    if (hold.pen === "text" && hold.frame) this.placeText(event, hold, hold.frame, edit);
    if (hold.pen) {
      if (hold.moved || hold.pen === "text") edit.onDrawn();
      return;
    }
    if (!hold.moved && hold.hit?.part) edit.onPart(hold.hit.part, hold.hit.sides);
  };

  private placeText(event: PointerEvent, hold: PointerHold, frame: Frame, edit: ChartEdit): void {
    const { spec, mark } = withMark(hold.spec, "text", [hold.from], frame);
    edit.onSpec(spec, hold.group);
    edit.onPart(
      { kind: "mark", mark },
      {
        left: event.clientX,
        right: event.clientX + TEXT_BOX_WIDTH_PX,
        top: event.clientY - TEXT_BOX_HALF_HEIGHT_PX,
        bottom: event.clientY + TEXT_BOX_HALF_HEIGHT_PX,
      },
    );
  }

  private readonly cancel = (): void => {
    this.hold = null;
  };

  private readonly leave = (): void => this.outlineHit(null);
}
