import * as THREE from "three";
import { drawIcon } from "./badge.ts";
import {
  type Canvas2D,
  createCanvas,
  drawPill,
  drawSpeechBubble,
  INK,
  type PlaceLabel,
  truncate,
} from "./canvas.ts";
import { buildChibiBody, type ChibiBody } from "./chibi_body.ts";
import {
  JOINTS,
  type Limbs,
  type Pose,
  restingLimbs,
  SEATED_LIFT,
  writeTargetLimbs,
} from "./chibi_poses.ts";
import { lookFor } from "./colors.ts";
import type { Icon } from "./director.ts";
import type { FloorPoint } from "./floor_plan.ts";
import type { Kit } from "./kit.ts";

export type ChibiOptions = {
  readonly kit: Kit;
  readonly name: string;
  readonly color: string;
  readonly scale: number;
  readonly reducedMotion: boolean;
  readonly isSeated: boolean;
};

export type LabelAnchor = {
  readonly x: number;
  readonly y: number;
  readonly pixelsPerUnit: number;
};

const WALK_SPEED_PER_SECOND = 2.4;
const EASING_PER_SECOND = 12;
const VISIBLE_CHANGE = 1e-4;
const LABEL_BASE_Y = 1.95;
const BLINK_PERIOD_SECONDS = 3.6;
const BLINK_SECONDS = 0.12;
const BUBBLE_SECONDS = 4;
const FADE_SECONDS = 0.8;
const MAX_BUBBLE_LENGTH = 30;
const MAX_NAME_LENGTH = 18;
const MAX_LABEL_LENGTH = 31;
const STATUS_CANVAS_PX = 96;
const STATUS_MARK_PX = 22;
const SITTING_POSES: ReadonlySet<Pose> = new Set(["sit", "read", "write", "type"]);

export class Chibi {
  readonly group: THREE.Group = new THREE.Group();
  pose: Pose = "idle";
  isTagged: boolean = true;
  grow: number = 1;
  yaw: number = 0;
  private elapsedSeconds: number = 0;
  private path: FloorPoint[] = [];
  private readonly rig: THREE.Group = new THREE.Group();
  private readonly body: ChibiBody;
  private readonly openEyeHeight: number;
  private readonly limbs: Limbs = restingLimbs();
  private readonly targetLimbs: Limbs = restingLimbs();
  private bubble: string | null = null;
  private bubbleUntil: number = 0;
  private readonly statusCanvas: HTMLCanvasElement = createCanvas(
    STATUS_CANVAS_PX,
    STATUS_CANVAS_PX,
  );
  private statusIcon: Icon | null = null;
  private isStatusDrawn: boolean = false;
  private statusUntil: number = Number.POSITIVE_INFINITY;
  private label: string | null = null;
  private labelUntil: number = Number.POSITIVE_INFINITY;
  private shownPose: Pose | null = null;
  private hasVisibleChange: boolean = true;
  private readonly name: string;
  private readonly color: string;
  private readonly scale: number;
  private readonly reducedMotion: boolean;
  private readonly isSeated: boolean;

  constructor({ kit, name, color, scale, reducedMotion, isSeated }: ChibiOptions) {
    this.name = name;
    this.color = color;
    this.scale = scale;
    this.reducedMotion = reducedMotion;
    this.isSeated = isSeated;
    this.group.add(this.rig);
    this.body = buildChibiBody(kit, this.rig, { look: lookFor(name), color });
    this.openEyeHeight = this.body.eyes[0].scale.y;
    this.update(0);
  }

  teleport({ x, z }: FloorPoint, yaw: number): void {
    this.group.position.set(x, 0, z);
    this.group.rotation.y = this.yaw = yaw;
    this.hasVisibleChange = true;
  }

  walk(path: FloorPoint[]): void {
    this.hasVisibleChange = true;
    if (this.reducedMotion) {
      const end = path.at(-1);
      if (end) this.group.position.set(end.x, 0, end.z);
      this.pose = "idle";
      return;
    }
    this.path = path.slice();
    this.pose = "walk";
  }

  setStatus(icon: Icon | null, lifetimeSeconds: number = Number.POSITIVE_INFINITY): void {
    this.statusIcon = icon;
    this.statusUntil = this.elapsedSeconds + lifetimeSeconds;
    this.isStatusDrawn = false;
    this.hasVisibleChange = true;
    if (icon)
      void drawIcon(this.statusCanvas, icon).then(() => {
        if (this.statusIcon !== icon) return;
        this.isStatusDrawn = true;
        this.hasVisibleChange = true;
      });
  }

  setLabel(text: string | null, lifetimeSeconds: number = Number.POSITIVE_INFINITY): void {
    if (text !== this.label) this.hasVisibleChange = true;
    this.label = text;
    this.labelUntil = this.elapsedSeconds + lifetimeSeconds;
  }

  get isSpeaking(): boolean {
    return this.bubble !== null;
  }

  hush(): void {
    this.bubble = null;
    this.hasVisibleChange = true;
  }

  say(text: string): void {
    this.bubble = truncate(text, MAX_BUBBLE_LENGTH);
    this.bubbleUntil = this.elapsedSeconds + BUBBLE_SECONDS;
    this.hasVisibleChange = true;
  }

  takeVisibleChange(): boolean {
    const changed = this.hasVisibleChange;
    this.hasVisibleChange = false;
    return changed;
  }

  get labelHeight(): number {
    return (LABEL_BASE_Y + (this.isSitting ? SEATED_LIFT : 0)) * this.scale;
  }

  private get isSitting(): boolean {
    return this.isSeated && SITTING_POSES.has(this.pose);
  }

  update(seconds: number): boolean {
    this.elapsedSeconds += seconds;
    this.expireMarks();
    if (this.pose === "walk") this.advanceWalk(seconds);
    const easing = this.reducedMotion ? 1 : Math.min(1, seconds * EASING_PER_SECOND);
    this.easeLimbs(easing);
    this.easeBody(easing);
    this.showProps();
    return this.pose === "walk";
  }

  private expireMarks(): void {
    if (this.bubble && this.elapsedSeconds > this.bubbleUntil) this.hush();
    if (this.statusIcon && this.elapsedSeconds > this.statusUntil) this.setStatus(null);
    if (this.label !== null && this.elapsedSeconds > this.labelUntil) {
      this.label = null;
      this.hasVisibleChange = true;
    }
  }

  private advanceWalk(seconds: number): void {
    const target = this.path[0];
    if (!target) {
      this.pose = "idle";
      return;
    }
    const position = this.group.position;
    const deltaX = target.x - position.x;
    const deltaZ = target.z - position.z;
    const distance = Math.hypot(deltaX, deltaZ);
    const stride = WALK_SPEED_PER_SECOND * seconds;
    if (distance <= stride) {
      position.set(target.x, 0, target.z);
      this.path.shift();
    } else {
      position.x += (deltaX / distance) * stride;
      position.z += (deltaZ / distance) * stride;
      this.yaw = Math.atan2(deltaX, deltaZ);
    }
  }

  private easeLimbs(easing: number): void {
    const time = this.reducedMotion ? 0 : this.elapsedSeconds;
    writeTargetLimbs(this.targetLimbs, this.pose, { time, isSitting: this.isSitting });
    for (const joint of JOINTS) {
      const change = (this.targetLimbs[joint] - this.limbs[joint]) * easing;
      this.limbs[joint] += change;
      if (Math.abs(change) > VISIBLE_CHANGE) this.hasVisibleChange = true;
    }
    const { limbs } = this;
    const { arms, legs, head } = this.body;
    arms[0].rotation.set(limbs.leftArmForward, 0, limbs.leftArmSide);
    arms[1].rotation.set(limbs.rightArmForward, 0, limbs.rightArmSide);
    legs[0].rotation.x = limbs.leftLeg;
    legs[1].rotation.x = limbs.rightLeg;
    head.rotation.set(limbs.headNod, limbs.headTurn, limbs.headTilt);
    this.rig.position.y = limbs.lift;
    this.rig.rotation.x = limbs.lean;
  }

  private easeBody(easing: number): void {
    const turn = this.yaw - this.group.rotation.y;
    const shortTurn = Math.atan2(Math.sin(turn), Math.cos(turn)) * easing;
    this.group.rotation.y += shortTurn;
    const size = this.scale * this.grow;
    if (Math.abs(shortTurn) > VISIBLE_CHANGE || size !== this.group.scale.x)
      this.hasVisibleChange = true;
    this.group.scale.setScalar(size);
  }

  private showProps(): void {
    const { pose } = this;
    const { book, paper, eyes } = this.body;
    if (pose !== this.shownPose) this.hasVisibleChange = true;
    this.shownPose = pose;
    book.visible = pose === "read" || pose === "write";
    book.rotation.x = pose === "write" ? 1.1 : 0.5;
    paper.visible = pose === "hold";
    const isBlinking =
      !this.reducedMotion && this.elapsedSeconds % BLINK_PERIOD_SECONDS < BLINK_SECONDS;
    for (const eye of eyes) eye.scale.y = this.openEyeHeight * (isBlinking ? 0.12 : 1);
  }

  private fadeUntil(until: number): number {
    if (this.reducedMotion) return 1;
    return Math.max(0, Math.min(1, (until - this.elapsedSeconds) / FADE_SECONDS));
  }

  drawOverlay(context: Canvas2D, anchor: LabelAnchor, placeLabel: PlaceLabel): void {
    context.globalAlpha = this.grow;
    let bottom = anchor.y;
    if (this.isTagged)
      bottom = drawPill(context, placeLabel, {
        centerX: anchor.x,
        bottom,
        text: truncate(this.name, MAX_NAME_LENGTH),
        fontPx: 11,
        ink: INK,
        dotColor: this.color,
      });
    if (this.label !== null) {
      context.globalAlpha = this.grow * this.fadeUntil(this.labelUntil);
      bottom = drawPill(context, placeLabel, {
        centerX: anchor.x,
        bottom,
        text: truncate(this.label, MAX_LABEL_LENGTH),
        fontPx: 10.5,
        ink: "#566373",
      });
      context.globalAlpha = this.grow;
    }
    if (this.bubble)
      drawSpeechBubble(context, placeLabel, { tipX: anchor.x, tipY: bottom, text: this.bubble });
    this.drawStatus(context, anchor);
    context.globalAlpha = 1;
  }

  private drawStatus(context: Canvas2D, { x, y, pixelsPerUnit }: LabelAnchor): void {
    if (!this.isStatusDrawn) return;
    const isBobbing = !this.reducedMotion && this.statusIcon === "wait";
    const bob = isBobbing ? Math.sin(this.elapsedSeconds * 2.5) * 2 : 0;
    context.globalAlpha = this.grow * this.fadeUntil(this.statusUntil);
    const halfMark = STATUS_MARK_PX / 2;
    context.drawImage(
      this.statusCanvas,
      x + 0.5 * this.scale * pixelsPerUnit - halfMark,
      y + 0.3 * this.scale * pixelsPerUnit - halfMark + bob,
      STATUS_MARK_PX,
      STATUS_MARK_PX,
    );
  }
}
