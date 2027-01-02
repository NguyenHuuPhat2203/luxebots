import * as THREE from "three";
import { context2d, fillRoundRect, type PlaceLabel } from "./canvas.ts";
import type { OfficeFigure } from "./figure_steps.ts";
import type { FloorPoint } from "./floor_plan.ts";
import type { OfficeRenderer } from "./office_renderer.ts";

export type OverflowBadge = { readonly deskCenter: FloorPoint; readonly count: number };

type ScreenPoint = { x: number; y: number };
type Box = { left: number; bottom: number; width: number; height: number };
type Frame = {
  readonly figures: Iterable<OfficeFigure>;
  readonly badges: Iterable<OverflowBadge>;
};

export const SUBAGENT_ROW_Z = 1;
const BADGE_OFFSET_X = 1.65;
const BADGE_Y = 0.9;
const BADGE_HEIGHT_PX = 22;
const LABEL_GAP_PX = 2;

function overlaps(box: Box, other: Box): boolean {
  return (
    box.left < other.left + other.width &&
    other.left < box.left + box.width &&
    box.bottom - box.height < other.bottom &&
    other.bottom - other.height < box.bottom
  );
}

export class LabelLayer {
  private readonly projected: THREE.Vector3 = new THREE.Vector3();
  private readonly placed: Box[] = [];
  private readonly namedRoles: Set<string> = new Set();
  private readonly top: ScreenPoint = { x: 0, y: 0 };
  private readonly below: ScreenPoint = { x: 0, y: 0 };
  private width: number = 0;
  private height: number = 0;

  constructor(private readonly view: OfficeRenderer) {}

  draw({ figures, badges }: Frame): void {
    const { labelCanvas, pixelRatio } = this.view;
    const context = context2d(labelCanvas);
    this.width = labelCanvas.width / pixelRatio;
    this.height = labelCanvas.height / pixelRatio;
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.clearRect(0, 0, this.width, this.height);
    this.placed.length = 0;
    this.namedRoles.clear();
    for (const figure of figures) this.drawFigure(context, figure);
    for (const badge of badges) this.drawBadge(context, badge);
  }

  private project(point: ScreenPoint, x: number, y: number, z: number): boolean {
    const projected = this.projected.set(x, y, z).project(this.view.camera);
    point.x = ((projected.x + 1) / 2) * this.width;
    point.y = ((1 - projected.y) / 2) * this.height;
    return Math.abs(projected.z) < 1;
  }

  private readonly placeLabel: PlaceLabel = ({
    left,
    bottom,
    width,
    height,
  }: Parameters<PlaceLabel>[0]) => {
    const box: Box = { left, bottom, width, height };
    for (let hasMoved = true; hasMoved; ) {
      hasMoved = false;
      for (const other of this.placed)
        if (overlaps(box, other)) {
          box.bottom = other.bottom - other.height - LABEL_GAP_PX;
          hasMoved = true;
        }
    }
    this.placed.push(box);
    return box.bottom;
  };

  private drawFigure(context: CanvasRenderingContext2D, figure: OfficeFigure): void {
    const { chibi, role, isSubagent } = figure;
    const { x, z } = chibi.group.position;
    const isTopVisible = this.project(this.top, x, chibi.labelHeight, z);
    const isBelowVisible = this.project(this.below, x, chibi.labelHeight - 1, z);
    chibi.isTagged = !isSubagent || !this.namedRoles.has(role);
    if (isSubagent) this.namedRoles.add(role);
    if (!isTopVisible || !isBelowVisible) return;
    const anchor = { x: this.top.x, y: this.top.y, pixelsPerUnit: this.below.y - this.top.y };
    chibi.drawOverlay(context, anchor, this.placeLabel);
  }

  private drawBadge(context: CanvasRenderingContext2D, { deskCenter, count }: OverflowBadge): void {
    const { x, z } = deskCenter;
    if (!this.project(this.top, x + BADGE_OFFSET_X, BADGE_Y, z + SUBAGENT_ROW_Z)) return;
    const text = `+${count}`;
    context.font = '500 12px "JetBrains Mono", ui-monospace, monospace';
    const width = context.measureText(text).width + 14;
    const plate = {
      left: this.top.x - width / 2,
      top: this.top.y - BADGE_HEIGHT_PX / 2,
      width,
      height: BADGE_HEIGHT_PX,
      radius: BADGE_HEIGHT_PX / 2,
    };
    fillRoundRect(context, plate, "rgba(39,50,63,.82)");
    context.fillStyle = "#fff";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(text, this.top.x, this.top.y + 0.5);
  }
}
