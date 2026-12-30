import { formatDuration } from "../blocks.ts";
import { Chibi } from "./chibi.ts";
import { colorFor } from "./colors.ts";
import type { Action, Cue } from "./director.ts";
import { type OfficeFigure, releaseSteps, type Step, stepsFor } from "./figure_steps.ts";
import type { DeskSpot, Spot } from "./floor_plan.ts";
import { LabelLayer, type OverflowBadge, SUBAGENT_ROW_Z } from "./label_layer.ts";
import { OfficeRenderer } from "./office_renderer.ts";
import { buildWorld, type World } from "./world.ts";

type NewFigure = {
  readonly id: string;
  readonly role: string;
  readonly isSubagent: boolean;
  readonly slot: number;
};

type ImmediateAction = Extract<Action, { kind: "say" | "status" | "label" | "release" }>;

const SUBAGENT_ROW_X = [-0.36, 0.36, -1.08, 1.08];
const SUBAGENT_SCALE = 0.8;
const SUBAGENT_EXIT_X = 1.5;
const MAX_SPEECH_BUBBLES = 3;
const MAX_QUEUED_ACTIONS = 6;
const DONE_MARK_SECONDS = 4;
const SUMMARY_SECONDS = 6;
const MAX_FRAME_SECONDS = 0.05;
const DOOR_FADE_DISTANCE = 2;
const QUOTA_LAMP_INTENSITY = 70;
const QUOTA_LAMP_PULSE_SPEED = 6;
const REPEATABLE_KINDS: ReadonlySet<Action["kind"]> = new Set(["enter", "leave", "idle"]);

function isImmediate(action: Action): action is ImmediateAction {
  const { kind } = action;
  return kind === "say" || kind === "status" || kind === "label" || kind === "release";
}

function subagentHome(desk: DeskSpot, slot: number): Spot {
  const z = desk.deskCenter.z + SUBAGENT_ROW_Z;
  return {
    x: desk.deskCenter.x + SUBAGENT_ROW_X[slot],
    z,
    yaw: 0,
    exit: { x: desk.deskCenter.x + SUBAGENT_EXIT_X, z },
  };
}

export class OfficeScene {
  private readonly world: World = buildWorld();
  private readonly figures = new Map<string, OfficeFigure>();
  private readonly view: OfficeRenderer;
  private readonly labels: LabelLayer;
  private readonly reducedMotion: boolean;
  private readonly overflowRoles = new Map<string, string>();
  private readonly overflowCounts = new Map<string, number>();
  private speakers: Chibi[] = [];
  private lastFrameAt: number = performance.now();
  private elapsedSeconds: number = 0;
  private frameRequest: number = 0;
  private isQuotaHit: boolean = false;
  private needsDraw: boolean = true;

  constructor(container: HTMLElement, { reducedMotion }: { reducedMotion: boolean }) {
    this.reducedMotion = reducedMotion;
    this.view = new OfficeRenderer(container, { reducedMotion, onViewChange: this.requestDraw });
    this.labels = new LabelLayer(this.view);
    for (const role of Object.keys(this.world.desks))
      this.addFigure({ id: role, role, isSubagent: false, slot: 0 });
    document.addEventListener("visibilitychange", this.followVisibility);
    document.fonts.addEventListener("loadingdone", this.requestDraw);
    this.followVisibility();
  }

  dispose(): void {
    cancelAnimationFrame(this.frameRequest);
    document.removeEventListener("visibilitychange", this.followVisibility);
    document.fonts.removeEventListener("loadingdone", this.requestDraw);
    this.world.dispose();
    this.view.dispose();
  }

  resize(): void {
    this.view.resize();
    this.requestDraw();
  }

  setQuotaHit(isQuotaHit: boolean): void {
    this.isQuotaHit = isQuotaHit;
    this.requestDraw();
  }

  setDusk(isDusk: boolean): void {
    this.world.setDusk(isDusk);
    this.requestDraw();
  }

  dispatch(cues: Cue[]): void {
    for (const cue of cues) this.dispatchCue(cue);
  }

  private readonly requestDraw = (): void => {
    this.needsDraw = true;
  };

  private readonly followVisibility = (): void => {
    cancelAnimationFrame(this.frameRequest);
    if (document.hidden) return;
    this.lastFrameAt = performance.now();
    this.needsDraw = true;
    this.frameRequest = requestAnimationFrame(this.tick);
  };

  private dispatchCue({ figureId, role, isSubagent, action }: Cue): void {
    if (isSubagent && this.overflowRoles.has(figureId)) {
      if (action.kind === "leave") this.removeOverflow(figureId);
      return;
    }
    let figure = this.figures.get(figureId);
    if (!figure && isSubagent && action.kind !== "leave")
      figure = this.enterSubagent(figureId, role);
    if (!figure) return;
    if (isImmediate(action)) this.applyNow(figure, action);
    else this.enqueue(figure, action);
  }

  private applyNow(figure: OfficeFigure, action: ImmediateAction): void {
    switch (action.kind) {
      case "say":
        this.speak(figure.chibi, action.text);
        break;
      case "status":
        figure.chibi.setStatus(
          action.icon,
          action.icon === "done" ? DONE_MARK_SECONDS : Number.POSITIVE_INFINITY,
        );
        break;
      case "label":
        figure.label = action.label;
        if (action.label?.isFading) figure.chibi.setLabel(action.label.text, SUMMARY_SECONDS);
        else this.tickLabel(figure);
        break;
      case "release":
        this.release(figure, action.approved);
        break;
    }
  }

  private speak(chibi: Chibi, text: string): void {
    chibi.say(text);
    this.speakers = this.speakers.filter((other) => other !== chibi && other.isSpeaking);
    this.speakers.push(chibi);
    while (this.speakers.length > MAX_SPEECH_BUBBLES) this.speakers.shift()?.hush();
  }

  private release(figure: OfficeFigure, approved: boolean): void {
    const isAtTable = this.world.meetingPlaces.includes(figure.walkingTo);
    if (!isAtTable) {
      figure.queue = figure.queue.filter((queued) => queued.kind !== "gate");
      return;
    }
    figure.queue = [];
    figure.steps = releaseSteps(figure, { approved });
    figure.isPoseStarted = false;
  }

  private enqueue(figure: OfficeFigure, action: Action): void {
    const { queue } = figure;
    if (queue.at(-1)?.kind === action.kind && !REPEATABLE_KINDS.has(action.kind)) return;
    if (queue.length > MAX_QUEUED_ACTIONS) queue.splice(1, queue.length - MAX_QUEUED_ACTIONS);
    queue.push(action);
  }

  private tickLabel({ chibi, label }: OfficeFigure): void {
    if (!label) {
      chibi.setLabel(null);
      return;
    }
    if (label.isFading) return;
    const { text, startedAt } = label;
    chibi.setLabel(
      startedAt === undefined ? text : `${text} · ${formatDuration(Date.now() - startedAt)}`,
    );
  }

  private enterSubagent(id: string, role: string): OfficeFigure | undefined {
    const usedSlots = new Set(
      [...this.figures.values()]
        .filter((other) => other.isSubagent && other.role === role)
        .map((other) => other.slot),
    );
    let slot = 0;
    while (usedSlots.has(slot)) slot++;
    if (slot < SUBAGENT_ROW_X.length) return this.addFigure({ id, role, isSubagent: true, slot });
    this.overflowRoles.set(id, role);
    this.overflowCounts.set(role, (this.overflowCounts.get(role) ?? 0) + 1);
    this.requestDraw();
    return undefined;
  }

  private removeOverflow(id: string): void {
    const role = this.overflowRoles.get(id);
    if (role === undefined) return;
    this.overflowRoles.delete(id);
    const count = (this.overflowCounts.get(role) ?? 0) - 1;
    if (count > 0) this.overflowCounts.set(role, count);
    else this.overflowCounts.delete(role);
    this.requestDraw();
  }

  private addFigure({ id, role, isSubagent, slot }: NewFigure): OfficeFigure {
    const desk = this.world.deskFor(role);
    const home: Spot = isSubagent ? subagentHome(desk, slot) : desk;
    const besideDesk: Spot = { x: desk.x - 1.4, z: desk.z + 0.15, yaw: 0.35 };
    const chibi = new Chibi({
      kit: this.world.kit,
      name: role,
      color: colorFor(role),
      scale: isSubagent ? SUBAGENT_SCALE : 1,
      reducedMotion: this.reducedMotion,
      isSeated: !isSubagent,
    });
    const start = isSubagent ? this.world.door : home;
    chibi.teleport(start, start.yaw);
    chibi.pose = isSubagent ? "idle" : "sit";
    this.world.scene.add(chibi.group);
    const figure: OfficeFigure = {
      chibi,
      role,
      isSubagent,
      home,
      besideDesk,
      slot,
      label: null,
      walkingTo: start,
      queue: [],
      steps: [],
      secondsLeft: 0,
      isPoseStarted: false,
    };
    this.figures.set(id, figure);
    return figure;
  }

  private advanceFigure(id: string, figure: OfficeFigure, seconds: number): void {
    const { chibi } = figure;
    this.tickLabel(figure);
    const distanceOut = this.world.door.x - chibi.group.position.x;
    chibi.grow = Math.max(0, Math.min(1, distanceOut / DOOR_FADE_DISTANCE));
    if (chibi.update(seconds)) return;
    this.startQueuedAction(figure);
    const step = figure.steps[0];
    if (step) this.runStep(id, figure, { step, seconds });
  }

  private startQueuedAction(figure: OfficeFigure): void {
    if (figure.steps.length) return;
    const action = figure.queue.shift();
    if (!action) return;
    const figures = (): OfficeFigure[] => [...this.figures.values()];
    figure.steps = stepsFor(figure, action, { world: this.world, figures });
    figure.isPoseStarted = false;
  }

  private finishStep(figure: OfficeFigure): void {
    figure.steps.shift();
    figure.isPoseStarted = false;
  }

  private runStep(
    id: string,
    figure: OfficeFigure,
    { step, seconds }: { step: Step; seconds: number },
  ): void {
    if ("walk" in step) {
      figure.walkingTo = step.destination;
      this.finishStep(figure);
      figure.chibi.walk(step.walk);
    } else if ("face" in step) {
      figure.chibi.yaw = step.face;
      this.finishStep(figure);
    } else if ("remove" in step) this.removeFigure(id, figure);
    else this.holdPose(figure, step, seconds);
  }

  private removeFigure(id: string, figure: OfficeFigure): void {
    this.speakers = this.speakers.filter((chibi) => chibi !== figure.chibi);
    this.world.scene.remove(figure.chibi.group);
    this.figures.delete(id);
    this.requestDraw();
  }

  private holdPose(
    figure: OfficeFigure,
    step: Extract<Step, { pose: unknown }>,
    seconds: number,
  ): void {
    if (!figure.isPoseStarted) {
      figure.isPoseStarted = true;
      figure.chibi.pose = step.pose;
      figure.secondsLeft = step.seconds;
      if (!figure.isSubagent)
        this.world.setDeskActivity(figure.role, {
          isLaptopOpen: !!step.isLaptopOpen,
          isBookOpen: !!step.isBookOpen,
        });
      this.requestDraw();
    }
    figure.secondsLeft -= seconds;
    if (figure.secondsLeft <= 0) this.finishStep(figure);
  }

  private quotaLampIntensity(): number {
    if (!this.isQuotaHit) return 0;
    if (this.reducedMotion) return QUOTA_LAMP_INTENSITY;
    const pulse = Math.sin(this.elapsedSeconds * QUOTA_LAMP_PULSE_SPEED) + 1;
    return pulse * QUOTA_LAMP_INTENSITY;
  }

  private takeNeedsDraw(): boolean {
    let needsDraw = this.needsDraw || !this.reducedMotion;
    for (const { chibi } of this.figures.values()) if (chibi.takeVisibleChange()) needsDraw = true;
    this.needsDraw = false;
    return needsDraw;
  }

  private *overflowBadges(): Iterable<OverflowBadge> {
    for (const [role, count] of this.overflowCounts)
      yield { deskCenter: this.world.deskFor(role).deskCenter, count };
  }

  private readonly tick = (now: number): void => {
    const seconds = Math.min((now - this.lastFrameAt) / 1000, MAX_FRAME_SECONDS);
    this.elapsedSeconds += seconds;
    this.lastFrameAt = now;
    for (const [id, figure] of this.figures) this.advanceFigure(id, figure, seconds);
    if (!this.reducedMotion) this.world.drift(this.elapsedSeconds);
    this.world.quotaLamp.intensity = this.quotaLampIntensity();
    this.view.updateControls();
    if (this.takeNeedsDraw()) {
      this.view.render(this.world.scene);
      this.labels.draw({ figures: this.figures.values(), badges: this.overflowBadges() });
    }
    this.frameRequest = requestAnimationFrame(this.tick);
  };
}
