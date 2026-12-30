import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Chibi, plate, type Pose } from "./chibi";
import type { Action, Cue, Label } from "./director";
import { formatDuration } from "../blocks.ts";
import { colorFor } from "./colors";
import { AISLE, BACK, buildWorld, type P, type Spot, type World } from "./world";

type Step =
  | { walk: P[]; to: Spot }
  | { pose: Pose; dur: number; laptop?: boolean; book?: boolean }
  | { remove: true }
  | { face: number };

type Fig = {
  chibi: Chibi;
  role: string;
  sub: boolean;
  home: Spot;
  stand: Spot; // beside the desk, where an idle figure stands
  at: Spot; // where the figure is, or is walking to (set when the walk starts: a release mid-trip routes from here)
  queue: Action[];
  steps: Step[];
  wait: number; // seconds left on the current pose step
  started: boolean;
  slot: number; // subagents: place in the row in front of their role's desk
  label: Label | null; // activity line; `since` ticks
};

/** Walk along a free lane (the front aisle or the back wall, whichever is shorter) so nobody cuts
 *  through a desk; desks have a side exit. */
function route(from: Spot, to: Spot): P[] {
  const a = from.exit ?? from,
    b = to.exit ?? to;
  const path: P[] = from.exit ? [from.exit] : [];
  if (Math.abs(a.x - b.x) >= 0.3) {
    const cost = (lane: number) => Math.abs(a.z - lane) + Math.abs(b.z - lane);
    const lane = cost(BACK) < cost(AISLE) ? BACK : AISLE;
    path.push({ x: a.x, z: lane }, { x: b.x, z: lane });
  }
  if (to.exit) path.push(to.exit);
  path.push({ x: to.x, z: to.z });
  return path;
}

/** Subagents of one role stand in a row in front of its desk, facing the room, the middle places
 *  first; more than these become a "+N" badge. */
const SUB_DX = [-0.36, 0.36, -1.08, 1.08],
  SUB_DZ = 1;
const BUBBLES = 3; // speech bubbles visible at once
/** The opening view: from the front, looking down at the middle of the room, low enough to see faces.
 *  `W`×`H` world units around `AT` always fit the canvas, whatever its shape. */
const AT = new THREE.Vector3(0.4, 0.4, 0),
  FROM = new THREE.Vector3(0, 0.58, 0.82),
  FOV = 30,
  W = 25,
  H = 15;

/** The office in WebGL with a 2D canvas over it for the labels (crisp text, and a label that would
 *  cover another moves up). Cues queue per figure; one loop advances the queues and draws both. */
export class OfficeScene {
  private readonly world: World = buildWorld();
  private readonly figures = new Map<string, Fig>();
  private readonly renderer = new THREE.WebGLRenderer({ antialias: true });
  private readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.5, 600);
  private readonly controls = new OrbitControls(this.camera, this.renderer.domElement);
  private readonly labels = document.createElement("canvas");
  private last = performance.now();
  private t = 0; // seconds of animation so far
  private raf = 0;
  private quotaHit = false;
  private speakers: Chibi[] = []; // visible bubbles, oldest first
  private extra = new Map<string, string>(); // subagents beyond the row: fig id → role (ponytail: not promoted when a slot frees)

  constructor(
    private readonly el: HTMLElement,
    private readonly still: boolean,
  ) {
    this.renderer.shadowMap.enabled = true;
    el.append(this.renderer.domElement, this.labels);
    this.camera.position.copy(AT).add(FROM);
    this.controls.target.copy(AT);
    this.controls.maxPolarAngle = Math.PI / 2.15; // never under the roof deck
    this.controls.minDistance = 6;
    this.controls.maxDistance = 90;
    this.controls.enableDamping = !still; // damping is a tween
    this.resize();
    for (const role of Object.keys(this.world.desks)) this.figure(role, role, false);
    this.raf = requestAnimationFrame(this.tick); // reduced motion differs only in what a tick does, not in whether it runs
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.controls.dispose();
    this.world.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.labels.remove();
  }

  /** Fit both canvases to the container, and step the camera back until the room fits (its angle stays). */
  resize() {
    const w = this.el.clientWidth || 800,
      h = this.el.clientHeight || 500,
      dpr = Math.min(devicePixelRatio, 2);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.labels.width = w * dpr;
    this.labels.height = h * dpr;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const far =
      Math.max(W / this.camera.aspect, H) / (2 * Math.tan(THREE.MathUtils.degToRad(FOV / 2)));
    this.camera.position.sub(this.controls.target).setLength(far).add(this.controls.target);
  }

  setQuotaHit(hit: boolean) {
    this.quotaHit = hit;
  }

  /** Evening (the dark theme) or day: the page's theme, passed in when it changes. */
  setDusk(on: boolean) {
    this.world.dusk(on);
  }

  /** Feed director cues. Same-kind busywork collapses into the queued one (5 reads = 1 trip). */
  dispatch(cues: Cue[]) {
    for (const c of cues) {
      const a = c.action;
      if (c.sub && this.extra.has(c.fig)) {
        if (a.kind === "leave") this.extra.delete(c.fig);
        continue;
      }
      let f = this.figures.get(c.fig);
      if (!f && c.sub && a.kind !== "leave") f = this.enter(c.fig, c.role);
      if (!f) continue;
      if (a.kind === "say") {
        f.chibi.say(a.text);
        this.speakers = this.speakers.filter((s) => s !== f.chibi && s.saying);
        this.speakers.push(f.chibi);
        while (this.speakers.length > BUBBLES) this.speakers.shift()?.hush(); // a new bubble evicts the oldest
        continue;
      }
      if (a.kind === "status") {
        f.chibi.setStatus(a.icon, a.icon === "done" ? 4 : Infinity);
        continue;
      }
      if (a.kind === "label") {
        f.label = a.label;
        if (a.label?.fade) f.chibi.setLabel(a.label.text, 6);
        else this.tickLabel(f);
        continue;
      }
      if (a.kind === "release") {
        const holding = this.world.meeting.includes(f.at);
        f.queue = holding ? [] : f.queue.filter((q) => q.kind !== "gate"); // a gate decided before the walk began never needs one
        if (!holding) continue;
        f.steps = [
          { pose: a.approved ? "nod" : "shrug", dur: 1.2 },
          { walk: route(f.at, f.home), to: f.home },
          { face: f.home.yaw },
          { pose: f.sub ? "idle" : "sit", dur: 0 },
        ];
        f.started = false;
        continue;
      }
      const last = f.queue[f.queue.length - 1];
      if (
        last &&
        last.kind === a.kind &&
        a.kind !== "enter" &&
        a.kind !== "leave" &&
        a.kind !== "idle"
      )
        continue;
      if (f.queue.length > 6) f.queue.splice(1, f.queue.length - 6);
      f.queue.push(a);
    }
  }

  /** Ticking activity line: `Edit app.py · 12s`. */
  private tickLabel(f: Fig) {
    if (f.label && !f.label.fade)
      f.chibi.setLabel(
        f.label.since === undefined
          ? f.label.text
          : `${f.label.text} · ${formatDuration(Date.now() - f.label.since)}`,
      );
    else if (!f.label) f.chibi.setLabel(null);
  }

  /** A subagent arrives: the first free place in its role's row, or (row full) only a count in the "+N" badge. */
  private enter(id: string, role: string): Fig | undefined {
    const used = new Set(
      [...this.figures.values()].filter((o) => o.sub && o.role === role).map((o) => o.slot),
    );
    let slot = 0;
    while (used.has(slot)) slot++;
    if (slot < SUB_DX.length) return this.figure(id, role, true, slot);
    this.extra.set(id, role);
  }

  private figure(id: string, role: string, sub: boolean, slot = 0): Fig {
    const desk = this.world.deskFor(role);
    // a subagent comes and goes by the free column right of its role's desk
    const z = desk.at.z + SUB_DZ;
    const home: Spot = sub
      ? { x: desk.at.x + SUB_DX[slot], z, yaw: 0, exit: { x: desk.at.x + 1.5, z } }
      : desk;
    const stand: Spot = { x: desk.x - 1.4, z: desk.z + 0.15, yaw: 0.35 };
    const chibi = new Chibi(this.world.kit, role, colorFor(role), sub ? 0.8 : 1, this.still, !sub);
    const start = sub ? this.world.door : home;
    chibi.teleport(start, start.yaw);
    chibi.pose = sub ? "idle" : "sit";
    this.world.scene.add(chibi.group);
    const f: Fig = {
      chibi,
      role,
      sub,
      home,
      stand,
      slot,
      label: null,
      at: start,
      queue: [],
      steps: [],
      wait: 0,
      started: false,
    };
    this.figures.set(id, f);
    return f;
  }

  private expand(f: Fig, a: Action): Step[] {
    const w = this.world,
      rest: Pose = f.sub ? "idle" : "sit";
    let at = f.at; // where this action's walks start: the end of the previous one
    const go = (to: Spot): Step[] => {
      const path = route(at, to);
      at = to;
      return [{ walk: path, to }, { face: to.yaw }];
    };
    switch (a.kind) {
      case "enter":
        return [...go(f.home), { pose: "idle", dur: 0.4 }];
      case "leave":
        return [...go(w.door), { remove: true }];
      case "fetch":
        return [
          ...go(w.shelf),
          { pose: "pick", dur: 0.9 },
          ...go(f.home),
          { pose: "read", dur: 2.6, book: true },
          { pose: rest, dur: 0 },
        ];
      case "read":
        return [
          { pose: "read", dur: 2.4, book: true },
          { pose: rest, dur: 0 },
        ];
      case "write":
        return [
          { pose: "write", dur: 2.6, book: true },
          { pose: rest, dur: 0 },
        ];
      case "type":
        return [
          { pose: "type", dur: 2.4, laptop: true },
          { pose: rest, dur: 0 },
        ];
      case "gate": {
        // a free place at the table (holders never stack); if nobody decides within the hold, go back to the desk
        const place =
          w.meeting.find((m) => ![...this.figures.values()].some((o) => o !== f && o.at === m)) ??
          w.meeting[0];
        return [...go(place), { pose: "hold", dur: 600 }, ...go(f.home), { pose: rest, dur: 0 }];
      }
      case "idle":
        // stand beside the desk (a direct step: the lanes of `route` are for crossing the room) / sit back down
        if (a.on)
          return [
            { walk: [f.stand], to: f.stand },
            { face: f.stand.yaw },
            { pose: "idle", dur: 0 },
          ];
        return f.at === f.home
          ? []
          : [{ walk: [f.home], to: f.home }, { face: f.home.yaw }, { pose: "sit", dur: 0 }];
      default:
        return [];
    }
  }

  private tick = (now: number) => {
    const dt = Math.min((now - this.last) / 1000, 0.05),
      door = this.world.door;
    this.t += dt;
    const t = this.t;
    this.last = now;
    for (const [id, f] of this.figures) {
      this.tickLabel(f);
      f.chibi.grow = Math.max(0, Math.min(1, (door.x - f.chibi.group.position.x) / 2)); // a visitor comes into being as it steps out of the lift hut
      if (f.chibi.update(dt)) continue; // still walking: nothing else advances
      const queued = f.steps.length === 0 ? f.queue.shift() : undefined;
      if (queued) {
        f.steps = this.expand(f, queued);
        f.started = false;
      }
      const s = f.steps[0];
      if (!s) continue;
      const next = () => {
        f.steps.shift();
        f.started = false;
      };
      if ("walk" in s) {
        f.at = s.to;
        next();
        f.chibi.walk(s.walk);
      } else if ("face" in s) {
        f.chibi.yaw = s.face;
        next();
      } else if ("remove" in s) {
        this.speakers = this.speakers.filter((c) => c !== f.chibi);
        this.world.scene.remove(f.chibi.group);
        this.figures.delete(id);
      } else {
        if (!f.started) {
          f.started = true;
          f.chibi.pose = s.pose;
          f.wait = s.dur;
          if (!f.sub) this.world.deskBusy(f.role, { laptop: !!s.laptop, book: !!s.book });
        }
        f.wait -= dt;
        if (f.wait <= 0) next();
      }
    }
    if (!this.still) this.world.drift(t);
    // quota hit: the room pulses red (reduced motion: steady)
    this.world.lamp.intensity = this.quotaHit ? (this.still ? 70 : (Math.sin(t * 6) + 1) * 70) : 0;
    this.controls.update();
    this.renderer.render(this.world.scene, this.camera);
    this.drawLabels();
    this.raf = requestAnimationFrame(this.tick);
  };

  private drawLabels() {
    // biome-ignore lint/style/noNonNullAssertion: a canvas that has no other context always gives a 2d one
    const c = this.labels.getContext("2d")!,
      dpr = this.renderer.getPixelRatio();
    const w = this.labels.width / dpr,
      h = this.labels.height / dpr,
      v = new THREE.Vector3();
    /** World point → CSS pixels, or null when it is behind the camera. */
    const see = (x: number, y: number, z: number): [number, number] | null => {
      v.set(x, y, z).project(this.camera);
      return Math.abs(v.z) < 1 ? [((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h] : null;
    };
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    const placed: [number, number, number, number][] = [];
    const free = (left: number, bottom: number, bw: number, bh: number) => {
      for (let moved = true; moved; ) {
        moved = false;
        for (const [l, b, pw, ph] of placed)
          if (left < l + pw && l < left + bw && bottom - bh < b && b - ph < bottom) {
            bottom = b - ph - 2;
            moved = true;
          }
      }
      placed.push([left, bottom, bw, bh]);
      return bottom;
    };
    const named = new Set<string>(); // subagents of one role: the first one carries the name for the row
    for (const f of this.figures.values()) {
      // desk roles come first in the map: their labels stay put
      const p = f.chibi.group.position,
        top = see(p.x, f.chibi.top, p.z),
        below = see(p.x, f.chibi.top - 1, p.z);
      f.chibi.tagged = !f.sub || !named.has(f.role);
      if (f.sub) named.add(f.role);
      if (top && below) f.chibi.overlay(c, top[0], top[1], below[1] - top[1], free);
    }
    for (const role of new Set(this.extra.values())) {
      // "+N" after the last place of a role's row
      const d = this.world.deskFor(role).at,
        at = see(d.x + 1.65, 0.9, d.z + SUB_DZ);
      if (!at) continue;
      const text = `+${[...this.extra.values()].filter((r) => r === role).length}`;
      c.font = '500 12px "JetBrains Mono", ui-monospace, monospace';
      const bw = c.measureText(text).width + 14;
      plate(c, at[0] - bw / 2, at[1] - 11, bw, 22, 11, "rgba(39,50,63,.82)");
      c.fillStyle = "#fff";
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText(text, at[0], at[1] + 0.5);
    }
  }
}
