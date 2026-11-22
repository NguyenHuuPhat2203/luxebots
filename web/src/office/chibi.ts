import * as THREE from "three";
import { drawIcon } from "./badge";
import type { Icon } from "./director";
import { hash } from "./colors";
import type { Kit, P } from "./world";

export type Pose =
  | "idle"
  | "walk"
  | "sit"
  | "read"
  | "write"
  | "type"
  | "hold"
  | "pick"
  | "nod"
  | "shrug";
type C = CanvasRenderingContext2D;
type Look = {
  skin: string;
  hair: string;
  style: "short" | "long" | "bun" | "curly" | "hardhat" | "robot";
  glasses?: boolean;
  phones?: boolean;
};

/** Who is who at a glance: each role keeps one face. Custom agents get theirs from the name hash. */
const LOOK: Record<string, Look> = {
  "tech-lead": { skin: "#f6d0ae", hair: "#5a4033", style: "short", glasses: true },
  "business-analyst": { skin: "#eebd99", hair: "#2c2e3a", style: "bun" },
  "ai-engineer": { skin: "#f1f4f7", hair: "#b9c3ce", style: "robot" },
  "software-engineer": { skin: "#cf966c", hair: "#2a2320", style: "curly", phones: true },
  "ui-engineer": { skin: "#f9d7bd", hair: "#f07a3c", style: "long" },
  "quality-assurance": { skin: "#e8b083", hair: "#3c2b22", style: "short" },
  "devops-engineer": { skin: "#dea878", hair: "#ffcf33", style: "hardhat" },
};
const SKIN = ["#f8d5b9", "#eebd99", "#d49b6d", "#b07850"],
  HAIR = ["#2c2e3a", "#5a4033", "#b5562b", "#e2b04a", "#8a8f99"];
const STYLE = ["short", "long", "bun", "curly"] as const;
function lookFor(name: string): Look {
  const h = hash(name);
  return (
    LOOK[name] ?? { skin: SKIN[h % 4], hair: HAIR[(h >>> 3) % 5], style: STYLE[(h >>> 6) % 4] }
  );
}

const INK = "#27323f",
  PANTS = "#3f4d62",
  FONT = '"Instrument Sans", system-ui, sans-serif';
const SIT = 0.2; // a seated figure's hips rest this much higher than a standing one's
const TALL = 1.95; // where the labels start, above the feet
const NECK = 0.95,
  FACE = 0.36; // the head turns at the neck; its centre is `FACE` above
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function plate(c: C, x: number, y: number, w: number, h: number, r: number, fill: string) {
  c.fillStyle = fill;
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fill();
}

/** Where a label of that size may go: its bottom edge, moved up past the labels already placed this frame. */
type Free = (left: number, bottom: number, w: number, h: number) => number;

/** Rounded label centred on `x` with its bottom at `y` or above (CSS pixels); returns the y above it. */
function pill(
  c: C,
  free: Free,
  x: number,
  y: number,
  text: string,
  size: number,
  ink: string,
  dot?: string,
) {
  c.font = `500 ${size}px ${FONT}`;
  const pad = 7,
    lead = dot ? 11 : 0,
    w = c.measureText(text).width + pad * 2 + lead,
    h = size + 7;
  y = free(x - w / 2, y, w, h);
  c.shadowColor = "rgba(30,50,70,.22)";
  c.shadowBlur = 5;
  c.shadowOffsetY = 1;
  plate(c, x - w / 2, y - h, w, h, h / 2, "rgba(255,255,255,.94)");
  c.shadowColor = "transparent";
  if (dot) {
    c.fillStyle = dot;
    c.beginPath();
    c.arc(x - w / 2 + pad + 3, y - h / 2, 3.5, 0, Math.PI * 2);
    c.fill();
  }
  c.fillStyle = ink;
  c.textAlign = "left";
  c.textBaseline = "middle";
  c.fillText(text, x - w / 2 + pad + lead, y - h / 2 + 0.5);
  return y - h - 3;
}

/** A chibi made of soft shapes: a big round head on a small body in the role's colour, facing +z.
 *  `group` holds position and heading (the stage walks it); inside, the limbs ease toward the pose.
 *  The name tag, activity line, marker and speech bubble are drawn over the scene by `overlay`. */
export class Chibi {
  readonly group = new THREE.Group();
  pose: Pose = "idle";
  private readonly speed = 2.4;
  tagged = true; // false: a neighbour in the same row already carries this name
  grow = 1; // the stage shrinks a visitor where the garden path ends
  yaw = 0; // the heading it turns toward
  private t = 0;
  private path: P[] = [];
  private readonly rig = new THREE.Group(); // everything above the ground: lifts when seated, bobs when walking
  private readonly head = new THREE.Group();
  private readonly arms: THREE.Group[];
  private readonly legs: THREE.Group[];
  private readonly eyes: THREE.Mesh[];
  private readonly eyeY: number; // the eyes' open height (they close to blink)
  private readonly book = new THREE.Group();
  private readonly paper = new THREE.Group();
  private readonly cur = new Array<number>(11).fill(0); // see `aim`
  private bubble: string | null = null;
  private bubbleUntil = 0;
  private readonly statusCanvas = document.createElement("canvas");
  private statusIcon: Icon | null = null;
  private statusReady = false;
  private statusUntil = Infinity;
  private label: string | null = null;
  private labelUntil = Infinity;

  /** `still` = prefers-reduced-motion: walks are jumps, poses are still frames, no bobbing/fades; the scene still updates.
   *  `seated` false: a visitor who reads/types standing beside a desk. */
  constructor(
    kit: Kit,
    private readonly name: string,
    private readonly color: string,
    private readonly size = 1,
    readonly still = false,
    readonly seated = true,
  ) {
    this.statusCanvas.width = this.statusCanvas.height = 96;
    const look = lookFor(name),
      { skin, hair, style } = look,
      robot = style === "robot";
    const g = this.rig,
      head = this.head,
      y = FACE;
    this.group.add(g);

    this.legs = [-1, 1].map((s) => {
      const leg = new THREE.Group();
      leg.position.set(s * 0.11, 0.4, 0);
      kit.pill(leg, 0.088, 0.36, [0, -0.19, 0], robot ? "#b9c3ce" : PANTS);
      kit.ball(leg, 0.1, [0, -0.34, 0.035], robot ? "#8d99a6" : INK, [1, 0.6, 1.4]);
      return leg;
    });
    this.arms = [-1, 1].map((s) => {
      const arm = new THREE.Group();
      arm.position.set(s * 0.27, 0.86, 0);
      kit.pill(arm, 0.075, 0.34, [0, -0.13, 0], robot ? "#cfd8e1" : color);
      kit.ball(arm, 0.085, [0, -0.32, 0], skin);
      return arm;
    });
    if (robot) {
      kit.box(g, [0.5, 0.54, 0.4], [0, 0.66, 0], "#e3e9ef", 0.15);
      kit.box(g, [0.26, 0.17, 0.04], [0, 0.72, 0.2], color, 0.02);
    } else kit.pill(g, 0.23, 0.6, [0, 0.66, 0], color).scale.z = 0.86;
    head.position.y = NECK;
    g.add(...this.legs, ...this.arms, head);

    if (robot) {
      kit.box(head, [0.8, 0.68, 0.7], [0, y, 0], skin, 0.24);
      kit.box(head, [0.62, 0.36, 0.08], [0, y + 0.01, 0.325], INK, 0.04);
      this.eyes = [-1, 1].map((s) =>
        kit.ball(head, 0.065, [s * 0.15, y + 0.02, 0.365], kit.lit("#6fe3ff"), [1, 1, 0.3]),
      );
      for (const s of [-1, 1]) kit.ball(head, 0.1, [s * 0.4, y, 0], hair, [0.5, 1, 1]);
      kit.rod(head, 0.016, 0.2, [0, y + 0.43, 0], hair);
      kit.ball(head, 0.065, [0, y + 0.56, 0], color);
    } else {
      kit.ball(head, 0.4, [0, y, 0], skin, [1, 0.93, 0.95]);
      for (const s of [-1, 1]) {
        kit.ball(head, 0.075, [s * 0.385, y - 0.03, 0], skin, [0.6, 1, 0.9]);
        kit.ball(
          head,
          0.07,
          [s * 0.25, y - 0.11, 0.275],
          kit.lit("#ffa3ad"),
          [1, 0.6, 0.2],
        ).rotation.y = s * 0.7;
        kit.ball(head, 0.018, [s * 0.14 + 0.02, y + 0.015, 0.378], kit.lit("#ffffff"));
      }
      this.eyes = [-1, 1].map((s) =>
        kit.ball(head, 0.055, [s * 0.14, y - 0.02, 0.35], kit.lit(INK), [1, 1.3, 0.5]),
      );
      kit.ring(head, 0.045, 0.012, [0, y - 0.115, 0.358], kit.lit("#b3554b"), Math.PI).rotation.z =
        Math.PI; // the lower half: a smile
      // hair: a cap of the ball, tipped back so the fringe sits high and the nape is covered
      const hat = style === "hardhat";
      const cap = kit.cap(
        head,
        0.425,
        hat ? 1.5 : 1.78,
        [0, y + (hat ? 0.07 : 0.012), hat ? 0 : -0.01],
        hair,
      );
      cap.rotation.x = hat ? -0.12 : -0.52;
      if (!hat) cap.scale.y *= 0.95;
      if (hat) {
        kit.rod(head, 0.5, 0.045, [0, y + 0.1, 0.03], "#f2b200").rotation.x = -0.12;
        kit.ball(head, 0.07, [0, y + 0.44, -0.04], "#f2b200", [1, 1, 4]).rotation.x = -0.12;
      } else if (style === "long") {
        kit.ball(head, 0.36, [0, y - 0.2, -0.2], hair, [1.12, 1.25, 0.62]);
        for (const s of [-1, 1]) kit.pill(head, 0.085, 0.42, [s * 0.37, y - 0.2, 0.03], hair);
      } else if (style === "bun") kit.ball(head, 0.17, [0, y + 0.43, -0.12], hair);
      else if (style === "curly")
        for (let i = 0; i < 16; i++) {
          const a = (Math.PI * ((i % 8) + 0.5)) / 8,
            back = i < 8 ? 0 : 1; // two arcs from ear to ear over the top
          kit.ball(
            head,
            0.14,
            [
              Math.cos(a) * (0.37 - back * 0.07),
              y + 0.02 + Math.sin(a) * (0.36 - back * 0.1),
              0.08 - back * 0.3,
            ],
            hair,
          );
        }
      if (look.glasses) {
        for (const s of [-1, 1]) kit.ring(head, 0.1, 0.014, [s * 0.14, y - 0.02, 0.385], INK);
        kit.box(head, [0.09, 0.025, 0.02], [0, y - 0.02, 0.39], INK, 0.01);
      }
      if (look.phones) {
        kit.ring(head, 0.45, 0.03, [0, y, 0], INK, Math.PI);
        for (const s of [-1, 1]) kit.ball(head, 0.13, [s * 0.42, y - 0.03, 0], color, [0.45, 1, 1]);
      }
    }

    // what the hands hold, cover toward the room: an open book (a notepad when writing), the gate paper
    kit.box(this.book, [0.44, 0.3, 0.03], [0, 0, 0], color, 0.015);
    kit.box(this.book, [0.4, 0.26, 0.03], [0, 0, -0.012], "#fffaf0", 0.01);
    this.book.position.set(0, 0.84, 0.36);
    kit.box(this.paper, [0.34, 0.44, 0.015], [0, 0, 0], "#ffffff", 0.007);
    for (let i = 0; i < 3; i++)
      kit.box(
        this.paper,
        [i === 1 ? 0.16 : 0.22, 0.02, 0.006],
        [i === 1 ? -0.03 : 0, 0.1 - i * 0.07, 0.008],
        "#c3ced8",
        0.003,
      );
    kit.ball(this.paper, 0.035, [0.09, -0.14, 0.006], "#ffc531", [1, 1, 0.3]);
    this.paper.position.set(0, 0.86, 0.39);
    this.paper.rotation.x = 0.2;
    g.add(this.book, this.paper);
    this.eyeY = this.eyes[0].scale.y;
    this.update(0);
  }

  teleport(p: P, yaw: number) {
    this.group.position.set(p.x, 0, p.z);
    this.group.rotation.y = this.yaw = yaw;
  }

  walk(path: P[]) {
    if (this.still) {
      // no walking: jump to the destination
      const end = path.at(-1);
      if (end) this.group.position.set(end.x, 0, end.z);
      this.pose = "idle";
      return;
    }
    this.path = path.slice();
    this.pose = "walk";
  }

  /** The one marker beside the head (`null` clears it). `ttl` seconds, then it fades (reduced motion: just goes). */
  setStatus(icon: Icon | null, ttl = Infinity) {
    this.statusIcon = icon;
    this.statusUntil = this.t + ttl;
    this.statusReady = false;
    if (icon)
      void drawIcon(this.statusCanvas, icon).then(() => {
        if (this.statusIcon === icon) this.statusReady = true; // else: replaced while the glyph loaded
      });
  }

  /** Quiet line above the name tag (`null` hides it); `ttl` seconds, then it fades. */
  setLabel(text: string | null, ttl = Infinity) {
    this.label = text;
    this.labelUntil = this.t + ttl;
  }

  get saying() {
    return this.bubble !== null;
  }

  hush() {
    this.bubble = null;
  }

  say(text: string, seconds = 4) {
    this.bubble = clip(text, 30);
    this.bubbleUntil = this.t + seconds;
  }

  private get sits() {
    const p = this.pose;
    return this.seated && (p === "sit" || p === "read" || p === "write" || p === "type");
  }

  /** Where the labels start: above the head, in world units over the ground. */
  get top() {
    return (TALL + (this.sits ? SIT : 0)) * this.size;
  }

  /** The pose as numbers the limbs ease toward: left arm (forward, sideways), right arm, left leg,
   *  right leg, head (nod, turn, tilt), lift, lean. Forward is negative; an arm's "sideways" is
   *  positive toward +x. */
  private aim(): number[] {
    const t = this.still ? 0 : this.t,
      leg = this.sits ? -1.45 : 0,
      up = this.sits ? SIT : 0;
    switch (this.pose) {
      case "walk": {
        const s = Math.sin(t * 10);
        return [
          s * 0.7,
          -0.1,
          -s * 0.7,
          0.1,
          -s * 0.6,
          s * 0.6,
          0,
          0,
          0,
          Math.abs(Math.cos(t * 10)) * 0.04,
          0.06,
        ];
      }
      case "sit":
        return [
          leg ? -0.5 : 0,
          -0.1,
          leg ? -0.5 : 0,
          0.1,
          leg,
          leg,
          0,
          Math.sin(t * 0.8) * 0.2,
          0,
          up,
          0,
        ];
      case "type":
        return [
          -1.05 + Math.sin(t * 14) * 0.1,
          0.25,
          -1.05 + Math.cos(t * 13) * 0.1,
          -0.25,
          leg,
          leg,
          0.22,
          0,
          0,
          up,
          0.05,
        ];
      case "read":
        return [-1.2, 0.4, -1.2, -0.4, leg, leg, 0.36 + Math.sin(t * 2) * 0.03, 0, 0, up, 0];
      case "write":
        return [
          -1.2,
          0.4,
          -1.05 + Math.sin(t * 9) * 0.07,
          -0.55 + Math.cos(t * 9) * 0.1,
          leg,
          leg,
          0.4,
          0,
          0,
          up,
          0.05,
        ];
      case "hold":
        return [-1.15, 0.35, -1.15, -0.35, 0, 0, 0, Math.sin(t * 1.5) * 0.35, 0, 0, 0]; // looking around for the human
      case "pick":
        return [-0.1, -0.1, -2.5, 0.1, 0, 0, -0.3, 0, 0, 0, 0];
      case "nod":
        return [0, -0.12, 0, 0.12, 0, 0, (Math.sin(t * 8) + 1) * 0.2, 0, 0, 0, 0];
      case "shrug":
        return [0, -1, 0, 1, 0, 0, 0, 0, Math.sin(t * 5) * 0.15, 0.03, 0];
      default:
        return [
          0,
          -0.12,
          0,
          0.12,
          0,
          0,
          0,
          Math.sin(t * 0.7) * 0.15,
          0,
          Math.sin(t * 2) * 0.008,
          0,
        ];
    }
  }

  /** Advance the walk and the limbs; `dt` in seconds. Returns true while a walk is still in progress. */
  update(dt: number) {
    this.t += dt;
    if (this.bubble && this.t > this.bubbleUntil) this.bubble = null;
    if (this.statusIcon && this.t > this.statusUntil) this.setStatus(null);
    if (this.label !== null && this.t > this.labelUntil) this.label = null;
    const at = this.group.position;
    if (this.pose === "walk") {
      const target = this.path[0];
      if (!target) {
        this.pose = "idle";
      } else {
        const dx = target.x - at.x,
          dz = target.z - at.z,
          dist = Math.hypot(dx, dz),
          step = this.speed * dt;
        if (dist <= step) {
          at.set(target.x, 0, target.z);
          this.path.shift();
        } else {
          at.x += (dx / dist) * step;
          at.z += (dz / dist) * step;
          this.yaw = Math.atan2(dx, dz);
        }
      }
    }
    const k = this.still ? 1 : Math.min(1, dt * 12),
      c = this.cur;
    const aim = this.aim();
    for (let i = 0; i < aim.length; i++) c[i] += (aim[i] - c[i]) * k;
    this.arms[0].rotation.set(c[0], 0, c[1]);
    this.arms[1].rotation.set(c[2], 0, c[3]);
    this.legs[0].rotation.x = c[4];
    this.legs[1].rotation.x = c[5];
    this.head.rotation.set(c[6], c[7], c[8]);
    this.rig.position.y = c[9];
    this.rig.rotation.x = c[10];
    const turn = this.yaw - this.group.rotation.y;
    this.group.rotation.y += Math.atan2(Math.sin(turn), Math.cos(turn)) * k; // the short way round
    this.group.scale.setScalar(this.size * this.grow);
    const pose = this.pose;
    this.book.visible = pose === "read" || pose === "write";
    this.book.rotation.x = pose === "write" ? 1.1 : 0.5;
    this.paper.visible = pose === "hold";
    const blink = !this.still && this.t % 3.6 < 0.12;
    for (const e of this.eyes) e.scale.y = this.eyeY * (blink ? 0.12 : 1);
    return this.pose === "walk";
  }

  /** Name tag, activity line, marker and speech bubble, in CSS pixels: `x`, `y` = where `top` is on screen, `u` = pixels per world unit there. */
  overlay(c: C, x: number, y: number, u: number, free: Free) {
    const fade = (until: number) =>
      this.still ? 1 : Math.max(0, Math.min(1, (until - this.t) / 0.8));
    c.globalAlpha = this.grow;
    let at = y;
    if (this.tagged) at = pill(c, free, x, at, clip(this.name, 18), 11, INK, this.color);
    if (this.label !== null) {
      c.globalAlpha = this.grow * fade(this.labelUntil);
      at = pill(c, free, x, at, clip(this.label, 31), 10.5, "#566373");
      c.globalAlpha = this.grow;
    }
    if (this.bubble) {
      c.font = `500 12px ${FONT}`;
      const w = c.measureText(this.bubble).width + 22;
      at = free(x - w / 2, at, w, 33);
      c.shadowColor = "rgba(30,50,70,.25)";
      c.shadowBlur = 8;
      c.shadowOffsetY = 2;
      plate(c, x - w / 2, at - 33, w, 27, 11, "#fff");
      c.shadowColor = "transparent";
      c.beginPath();
      c.moveTo(x - 6, at - 7);
      c.lineTo(x + 6, at - 7);
      c.lineTo(x, at);
      c.fill();
      c.fillStyle = INK;
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText(this.bubble, x, at - 19);
    }
    if (this.statusReady) {
      // the waiting hand bobs gently
      const bob = this.still || this.statusIcon !== "wait" ? 0 : Math.sin(this.t * 2.5) * 2;
      c.globalAlpha = this.grow * fade(this.statusUntil);
      c.drawImage(
        this.statusCanvas,
        x + 0.5 * this.size * u - 11,
        y + 0.3 * this.size * u - 11 + bob,
        22,
        22,
      );
    }
    c.globalAlpha = 1;
  }
}
