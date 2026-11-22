import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

/** Stable hash of a name (custom agents pick colours / looks from it). */
export function hash(name: string): number {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}

/** Role → shirt, chair, book cover, desk stripe, name-tag dot (the hues of the r-* colours in app.css). */
export const ROLE_COLOR: Record<string, string> = {
  "tech-lead": "#f5b301",
  "business-analyst": "#3b82f6",
  "ai-engineer": "#e6c700",
  "software-engineer": "#22b55f",
  "ui-engineer": "#f0569b",
  "quality-assurance": "#14b8c8",
  "devops-engineer": "#f97f2e",
};

/** Custom agents (roster) have no fixed colour: hash the name to a hue (the violet band is skipped). */
export function colorFor(name: string): string {
  if (ROLE_COLOR[name]) return ROLE_COLOR[name];
  const h = hash(name) % 300;
  return `hsl(${h < 250 ? h : h + 60}, 70%, 56%)`;
}

export type P = { x: number; z: number };
/** A place to stand, facing `yaw` (0 = toward the viewer). `exit`: step aside there before walking off. */
export type Spot = P & { yaw: number; exit?: P };
/** The seat behind a desk; `at` is the desk itself. */
export type Desk = Spot & { at: P };
type V3 = [number, number, number];

/** Everything in the office is made of these: soft-edged shapes in flat matt colours. Geometries
 *  and materials are shared by key and freed together. Positions are the shape's centre. */
export class Kit {
  private readonly mats = new Map<string, THREE.Material>();
  private readonly geos = new Map<string, THREE.BufferGeometry>();

  mat(color: string): THREE.Material {
    let m = this.mats.get(color);
    if (!m) {
      m = new THREE.MeshLambertMaterial({ color });
      this.mats.set(color, m);
    }
    return m;
  }

  /** A colour that light and shadow leave alone: glass, a lamp, a robot's eyes. */
  lit(color: string): THREE.Material {
    let m = this.mats.get(`lit${color}`);
    if (!m) {
      m = new THREE.MeshBasicMaterial({ color });
      this.mats.set(`lit${color}`, m);
    }
    return m;
  }

  /** A material only the caller uses (it will change its glow). */
  own(color: string) {
    const m = new THREE.MeshLambertMaterial({ color });
    this.mats.set(`own${this.mats.size}`, m);
    return m;
  }

  private mesh(
    to: THREE.Object3D,
    key: string,
    make: () => THREE.BufferGeometry,
    at: V3,
    color: string | THREE.Material,
  ) {
    let g = this.geos.get(key);
    if (!g) {
      g = make();
      this.geos.set(key, g);
    }
    const m = new THREE.Mesh(g, typeof color === "string" ? this.mat(color) : color);
    m.position.set(...at);
    m.castShadow = m.receiveShadow = true;
    to.add(m);
    return m;
  }

  /** Box with rounded edges (a small rounding needs fewer facets). */
  box(to: THREE.Object3D, [w, h, d]: V3, at: V3, color: string | THREE.Material, r = 0.06) {
    return this.mesh(
      to,
      `b${w},${h},${d},${r}`,
      () => new RoundedBoxGeometry(w, h, d, r < 0.1 ? 2 : 4, r),
      at,
      color,
    );
  }

  /** Ball of radius `r`, stretched by `s` (a small one needs fewer facets). */
  ball(to: THREE.Object3D, r: number, at: V3, color: string | THREE.Material, s: V3 = [1, 1, 1]) {
    const n = r < 0.15 ? 10 : 24;
    const m = this.mesh(to, `s${n}`, () => new THREE.SphereGeometry(1, n, n * 0.7), at, color);
    m.scale.set(r * s[0], r * s[1], r * s[2]);
    return m;
  }

  /** The top of a ball, down to `angle` from its pole: hair, a helmet. */
  cap(to: THREE.Object3D, r: number, angle: number, at: V3, color: string | THREE.Material) {
    const m = this.mesh(
      to,
      `h${angle}`,
      () => new THREE.SphereGeometry(1, 24, 12, 0, Math.PI * 2, 0, angle),
      at,
      color,
    );
    m.scale.setScalar(r);
    return m;
  }

  /** Upright cylinder `h` tall; `top` ≠ `r` tapers it. */
  rod(to: THREE.Object3D, r: number, h: number, at: V3, color: string | THREE.Material, top = r) {
    return this.mesh(
      to,
      `c${r},${top},${h}`,
      () => new THREE.CylinderGeometry(top, r, h, 24),
      at,
      color,
    );
  }

  /** Upright capsule, `h` tall with its round ends. */
  pill(to: THREE.Object3D, r: number, h: number, at: V3, color: string | THREE.Material) {
    return this.mesh(
      to,
      `p${r},${h}`,
      () => new THREE.CapsuleGeometry(r, h - 2 * r, 6, 16),
      at,
      color,
    );
  }

  /** Ring (or the upper `arc` of one) facing the viewer. */
  ring(
    to: THREE.Object3D,
    r: number,
    tube: number,
    at: V3,
    color: string | THREE.Material,
    arc = Math.PI * 2,
  ) {
    return this.mesh(
      to,
      `t${r},${tube},${arc}`,
      () => new THREE.TorusGeometry(r, tube, 8, 24, arc),
      at,
      color,
    );
  }

  dispose() {
    for (const g of this.geos.values()) g.dispose();
    for (const m of this.mats.values()) m.dispose();
  }
}

/** Floor plan (x right, z toward the viewer). Desks in three rows, the tech-lead at the back, a
 *  bookcase on the back wall, a lounge on the left, the door in the right wall with a garden path
 *  behind it, a meeting table for human gates. Figures walk along the free lanes at z = AISLE
 *  (front) and z = BACK (along the back wall) and the free columns right of each desk. */
export const AISLE = 5.4,
  BACK = -6;
const ROOM = { x0: -9, x1: 9, z0: -7, z1: 6.5 },
  WALL = 2.6,
  DOOR_Z = -3.6,
  LANE_X = 8;
const MEET = { x: 5.6, z: 3.2 },
  SHELF_X = -6.8;
const DESK_AT: Record<string, [number, number]> = {
  "tech-lead": [-1, -4],
  "business-analyst": [-4, -0.5],
  "devops-engineer": [-1, -0.5],
  "ai-engineer": [2, -0.5],
  "software-engineer": [-4, 2.5],
  "ui-engineer": [-1, 2.5],
  "quality-assurance": [2, 2.5],
};
/** Guest desks for custom agents, handed out in order of first sight. */
const GUEST_AT: [number, number][] = [
  [2, -4],
  [5, -4],
  [-4, -4],
  [-7, -0.5],
];
const COVERS = Object.values(ROLE_COLOR);
const CREAM = "#fff6e8",
  MINT = "#c5eedf",
  WOOD = "#e8b47c",
  LEAF = "#5fcf78",
  BLOSSOM = "#ffb3cf";
/** Repeatable 0..1 noise: the garden and the bookcase look the same on every load. */
const rnd = (i: number) => {
  const s = Math.sin(i * 127.1) * 43758.5453;
  return s - Math.floor(s);
};

/** Daylight, and the dark theme's evening: sky from `top` to `low` at the horizon, the two lights, the lamps indoors. */
const DAY = {
  top: "#58b9ff",
  low: "#dff3ff",
  sky: "#ffffff",
  ground: "#f6e9d4",
  hemi: 1.9,
  sun: "#fff1dc",
  power: 2,
  glow: 0,
};
const DUSK = {
  top: "#16233f",
  low: "#4f6f96",
  sky: "#a3b6dd",
  ground: "#4a5560",
  hemi: 1.1,
  sun: "#c6d8ff",
  power: 0.7,
  glow: 75,
};

export type World = {
  scene: THREE.Scene;
  kit: Kit;
  desks: Record<string, Desk>;
  /** Desk for any name: a role's own desk, else a guest desk built on first use. */
  deskFor: (name: string) => Desk;
  /** What its figure does at the desk: the laptop's lid lights while it types (`laptop`), the closed book disappears from the
   *  desk while it reads or writes in it (`book`). A role without a desk is ignored. */
  deskBusy: (role: string, use: { laptop: boolean; book: boolean }) => void;
  shelf: Spot;
  door: Spot; // out on the garden path
  meeting: Spot[]; // places along the table's far side, centre first: gate holders each get their own
  lamp: THREE.PointLight; // red, lit by the stage when the quota is hit
  /** Evening (the dark theme) or day. */
  dusk: (on: boolean) => void;
  /** Clouds drift; `t` in seconds. */
  drift: (t: number) => void;
  dispose: () => void;
};

export function buildWorld(): World {
  const scene = new THREE.Scene(),
    kit = new Kit();
  const owned: { dispose(): void }[] = [kit];
  const { x0, x1, z0, z1 } = ROOM;

  // sky dome, lawn, light
  const skyCanvas = document.createElement("canvas");
  skyCanvas.width = 4;
  skyCanvas.height = 256;
  const skyMap = new THREE.CanvasTexture(skyCanvas);
  skyMap.colorSpace = THREE.SRGBColorSpace;
  const flat = (g: THREE.BufferGeometry, m: THREE.Material) => {
    owned.push(g, m);
    const mesh = new THREE.Mesh(g, m);
    scene.add(mesh);
    return mesh;
  };
  flat(
    new THREE.SphereGeometry(220, 24, 16),
    new THREE.MeshBasicMaterial({ map: skyMap, side: THREE.BackSide, fog: false }),
  );
  const lawn = flat(
    new THREE.CircleGeometry(200, 48),
    new THREE.MeshLambertMaterial({ color: "#9fe38a" }),
  );
  lawn.rotation.x = -Math.PI / 2;
  lawn.position.y = -0.05;
  lawn.receiveShadow = true;
  scene.fog = new THREE.Fog(0, 45, 150);
  const hemi = new THREE.HemisphereLight();
  const sun = new THREE.DirectionalLight();
  sun.position.set(9, 17, 11);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.radius = 4;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;
  Object.assign(sun.shadow.camera, { left: -19, right: 19, top: 19, bottom: -19, far: 70 });
  const glow = new THREE.PointLight("#ffd9a0", 0, 40); // the room's own light, in the evening
  glow.position.set(0, 4.5, -0.5);
  const lamp = new THREE.PointLight("#ff3b3b", 0, 30);
  lamp.position.set(0, 3, 0);
  scene.add(hemi, sun, glow, lamp);
  owned.push(skyMap, { dispose: () => sun.shadow.map?.dispose() });
  const dusk = (on: boolean) => {
    const p = on ? DUSK : DAY,
      // biome-ignore lint/style/noNonNullAssertion: a canvas that has no other context always gives a 2d one
      g = skyCanvas.getContext("2d")!,
      fade = g.createLinearGradient(0, 0, 0, 256);
    fade.addColorStop(0, p.top);
    fade.addColorStop(0.5, p.low); // the dome's equator is the horizon
    g.fillStyle = fade;
    g.fillRect(0, 0, 4, 256);
    skyMap.needsUpdate = true;
    // biome-ignore lint/style/noNonNullAssertion: the scene's fog is set above
    scene.fog!.color.set(p.low);
    hemi.color.set(p.sky);
    hemi.groundColor.set(p.ground);
    hemi.intensity = p.hemi;
    sun.color.set(p.sun);
    sun.intensity = p.power;
    glow.intensity = p.glow;
  };
  dusk(false);

  const group = (x: number, y: number, z: number, yaw = 0, to: THREE.Object3D = scene) => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = yaw;
    to.add(g);
    return g;
  };
  const plant = (x: number, y: number, z: number, s = 1, to: THREE.Object3D = scene) => {
    const g = group(x, y, z, 0, to);
    g.scale.setScalar(s);
    kit.rod(g, 0.2, 0.42, [0, 0.21, 0], "#ff9f6b", 0.27);
    kit.rod(g, 0.29, 0.07, [0, 0.42, 0], "#ffb489");
    for (let i = 0; i < 7; i++) {
      const leaf = group(0, 0.42, 0, i * 0.9, g);
      leaf.rotation.z = i ? 0.55 : 0;
      kit.ball(leaf, 0.42, [0, 0.4, 0], i % 2 ? "#3fbf7a" : "#58d48d", [0.3, 1, 0.12]);
    }
  };
  const chair = (x: number, z: number, yaw: number, color: string, to: THREE.Object3D = scene) => {
    const g = group(x, 0, z, yaw, to);
    kit.rod(g, 0.3, 0.05, [0, 0.03, 0], "#aab6c2");
    kit.rod(g, 0.05, 0.4, [0, 0.24, 0], "#aab6c2");
    kit.box(g, [0.64, 0.13, 0.6], [0, 0.46, 0], color, 0.06);
    kit.box(g, [0.64, 0.66, 0.13], [0, 0.86, -0.29], color, 0.06);
  };
  const tree = (x: number, z: number, s: number, leaf = LEAF) => {
    const g = group(x, -0.05, z);
    g.scale.setScalar(s);
    kit.rod(g, 0.22, 1.6, [0, 0.8, 0], "#b98552", 0.15);
    for (const [bx, by, bz, r] of [
      [0, 2.6, 0, 1.25],
      [-0.8, 2.1, 0.2, 0.9],
      [0.8, 2.15, -0.2, 0.95],
      [0.1, 2.05, 0.75, 0.75],
    ])
      kit.ball(g, r, [bx, by, bz], leaf);
  };
  const bush = (x: number, z: number, s: number) => {
    const g = group(x, -0.05, z);
    g.scale.setScalar(s);
    for (const [bx, by, r] of [
      [0, 0.42, 0.6],
      [-0.55, 0.32, 0.45],
      [0.55, 0.34, 0.48],
    ])
      kit.ball(g, r, [bx, by, 0], "#4fc06a");
    for (const [bx, by, bz] of [
      [-0.3, 0.8, 0.3],
      [0.25, 0.9, 0.2],
      [0.6, 0.55, 0.35],
      [-0.65, 0.5, 0.3],
    ])
      kit.ball(g, 0.07, [bx, by, bz], "#ffe8f1");
  };

  // floor: a plinth, and planks drawn once on a canvas
  kit.box(scene, [19.2, 0.4, 14.4], [0, -0.2, -0.4], "#dcc294", 0.16);
  const planks = document.createElement("canvas");
  planks.width = planks.height = 256;
  // biome-ignore lint/style/noNonNullAssertion: a canvas that has no other context always gives a 2d one
  const pg = planks.getContext("2d")!;
  pg.fillStyle = "#f8e7c4";
  pg.fillRect(0, 0, 256, 256);
  pg.strokeStyle = "#eed9ad";
  pg.lineWidth = 3;
  for (let i = 0; i < 4; i++) {
    const y = i * 64,
      x = i % 2 ? 64 : 192;
    pg.beginPath();
    pg.moveTo(0, y + 1.5);
    pg.lineTo(256, y + 1.5);
    pg.moveTo(x, y);
    pg.lineTo(x, y + 64);
    pg.stroke();
  }
  const wood = new THREE.CanvasTexture(planks);
  wood.wrapS = wood.wrapT = THREE.RepeatWrapping;
  wood.repeat.set(4.5, 5);
  wood.colorSpace = THREE.SRGBColorSpace;
  wood.anisotropy = 8;
  const floor = flat(
    new THREE.PlaneGeometry(x1 - x0, z1 - z0),
    new THREE.MeshLambertMaterial({ map: wood }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, 0.004, (z0 + z1) / 2);
  floor.receiveShadow = true;
  owned.push(wood);

  // walls with a mint dado: back, left, and right with the door opening
  kit.box(scene, [18.6, WALL, 0.3], [0, WALL / 2, z0 - 0.15], CREAM, 0.1);
  kit.box(scene, [18, 0.9, 0.08], [0, 0.45, z0 + 0.03], MINT, 0.03);
  const side = (s: number, za: number, zb: number) => {
    kit.box(scene, [0.3, WALL, zb - za], [s * 9.15, WALL / 2, (za + zb) / 2], CREAM, 0.1);
    kit.box(scene, [0.08, 0.9, zb - za - 0.1], [s * 8.97, 0.45, (za + zb) / 2], MINT, 0.03);
  };
  side(-1, z0 - 0.3, z1);
  side(1, z0 - 0.3, DOOR_Z - 0.85);
  side(1, DOOR_Z + 0.85, z1);
  kit.box(scene, [0.3, 0.5, 1.9], [9.15, WALL - 0.25, DOOR_Z], CREAM, 0.1);
  kit.box(scene, [1.5, 2.05, 0.09], [10.05, 1.03, DOOR_Z - 0.82], "#ffc27a", 0.04); // the door, open
  kit.ball(scene, 0.07, [10.6, 1, DOOR_Z - 0.74], "#fff6e8");
  kit.box(scene, [1, 0.05, 1.3], [8.2, 0.02, DOOR_Z], "#ffb86b", 0.02); // doormat

  // back wall: windows, the team's board, a clock
  for (const x of [0.9, 4.1, 7.2]) {
    kit.box(scene, [2.3, 1.3, 0.12], [x, 1.75, z0 + 0.03], "#ffffff", 0.05);
    kit.box(scene, [2.06, 1.06, 0.14], [x, 1.75, z0 + 0.04], kit.lit("#a9ddff"), 0.03);
    kit.box(scene, [0.07, 1.06, 0.18], [x, 1.75, z0 + 0.04], "#ffffff", 0.02);
    kit.box(scene, [2.5, 0.08, 0.26], [x, 1.07, z0 + 0.1], "#ffffff", 0.03);
  }
  kit.box(scene, [2.5, 1.3, 0.08], [-3.3, 1.8, z0 + 0.03], "#d5dee6", 0.04);
  kit.box(scene, [2.36, 1.16, 0.1], [-3.3, 1.8, z0 + 0.03], "#ffffff", 0.03);
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3 - (i % 2); j++)
      kit.box(
        scene,
        [0.5, 0.26, 0.03],
        [-4.08 + i * 0.78 + (j % 2) * 0.08, 2.14 - j * 0.34, z0 + 0.09],
        COVERS[(i * 3 + j * 2) % COVERS.length],
        0.02,
      );
  const clock = group(-1.25, 2.05, z0 + 0.04);
  clock.rotation.x = Math.PI / 2;
  kit.rod(clock, 0.3, 0.06, [0, 0, 0], "#27323f");
  kit.rod(clock, 0.25, 0.08, [0, 0, 0], "#ffffff");
  kit.box(scene, [0.04, 0.2, 0.02], [-1.25, 2.13, z0 + 0.09], "#27323f", 0.01);
  kit.box(scene, [0.14, 0.04, 0.02], [-1.19, 2.05, z0 + 0.09], "#27323f", 0.01);

  // bookcase on the back wall: where the figures fetch a book
  const bz = z0 + 0.26;
  kit.box(scene, [3.1, 2.3, 0.06], [SHELF_X, 1.15, z0 + 0.04], "#cf955c", 0.02);
  for (const s of [-1, 1])
    kit.box(scene, [0.1, 2.3, 0.5], [SHELF_X + s * 1.5, 1.15, bz], WOOD, 0.04);
  for (let i = 0; i < 5; i++)
    kit.box(scene, [3, 0.08, 0.5], [SHELF_X, 0.06 + i * 0.55, bz], WOOD, 0.03);
  for (let i = 0, n = 0; i < 4; i++)
    for (let x = SHELF_X - 1.4; x < SHELF_X + 1.28; n++) {
      const w = 0.1 + Math.floor(rnd(n) * 3) * 0.03,
        h = 0.3 + Math.floor(rnd(n + 50) * 3) * 0.06;
      if (rnd(n + 9) > 0.12)
        kit.box(
          scene,
          [w, h, 0.34],
          [x + w / 2, 0.1 + i * 0.55 + h / 2, bz + 0.03],
          COVERS[Math.floor(rnd(n + 3) * COVERS.length)],
          0.02,
        );
      x += w + 0.015;
    }

  // lounge on the left wall
  kit.box(scene, [0.95, 0.42, 2.7], [-8.35, 0.25, 2.9], "#7fd6c2", 0.14);
  kit.box(scene, [0.32, 0.9, 2.7], [-8.68, 0.5, 2.9], "#7fd6c2", 0.14);
  for (const s of [-1, 1]) {
    kit.box(scene, [0.95, 0.62, 0.3], [-8.35, 0.34, 2.9 + s * 1.35], "#6ccab5", 0.13);
    kit.box(scene, [0.7, 0.16, 1.1], [-8.25, 0.5, 2.9 + s * 0.57], "#a5e6d6", 0.07);
    kit.box(scene, [0.05, 0.7, 0.9], [-8.97, 1.75, 2.9 + s * 0.6], "#ffffff", 0.03);
    kit.box(
      scene,
      [0.06, 0.54, 0.74],
      [-8.96, 1.75, 2.9 + s * 0.6],
      s < 0 ? "#ffd36b" : "#8fd0ff",
      0.03,
    );
  }
  kit.ball(scene, 0.24, [-8.4, 0.72, 2.1], "#ffc531", [1, 0.8, 1]);
  kit.rod(scene, 0.32, 0.5, [-8.3, 0.25, 0.75], "#ffffff");
  plant(-8.3, 0.5, 0.75, 0.6);

  // meeting table for human gates: a rug, chairs on three sides (the figure stands on the fourth)
  const { x: mx, z: mz } = MEET;
  kit.rod(scene, 2.6, 0.03, [mx, 0.015, mz], "#bfe6ff");
  kit.rod(scene, 2.15, 0.04, [mx, 0.02, mz], "#d9f1ff");
  kit.rod(scene, 0.5, 0.06, [mx, 0.03, mz], "#d9c8ab");
  kit.rod(scene, 0.12, 0.74, [mx, 0.4, mz], "#d9c8ab");
  kit.rod(scene, 1.05, 0.09, [mx, 0.8, mz], "#ffffff");
  plant(mx, 0.84, mz, 0.5);
  chair(mx - 1.5, mz, Math.PI / 2, "#7fd6c2");
  chair(mx + 1.5, mz, -Math.PI / 2, "#7fd6c2");
  chair(mx, mz + 1.5, Math.PI, "#7fd6c2");

  // corners: plants, a floor lamp, a bin
  plant(-8.4, 0, 6);
  plant(8.5, 0, 6);
  kit.rod(scene, 0.22, 0.05, [8.55, 0.03, -6.55], "#aab6c2");
  kit.rod(scene, 0.03, 1.7, [8.55, 0.85, -6.55], "#aab6c2");
  kit.rod(scene, 0.3, 0.36, [8.55, 1.82, -6.55], kit.lit("#fff0bd"), 0.18);
  kit.rod(scene, 0.2, 0.46, [8.6, 0.23, -1.7], "#cbd5df", 0.25);

  // garden: the path the visitors take, trees, bushes, flowers, far hills, clouds
  kit.box(scene, [9, 0.1, 1.7], [14, -0.05, DOOR_Z], "#f4e3b8", 0.05);
  for (let i = 0; i < 9; i++)
    kit.rod(
      scene,
      0.3,
      0.03,
      [10.2 + i * 0.95, 0.01, DOOR_Z + (i % 2 ? 0.3 : -0.3)],
      "#e7d19f",
    ).scale.z = 0.7;
  for (const [x, z, s, bloom] of [
    [-12.5, -9.5, 1.1, 0],
    [-6, -11.5, 1.25, 0],
    [1, -12.5, 1.05, 1],
    [8, -11.5, 1.2, 0],
    [14.5, -9.5, 1.1, 0],
    [-13.5, -2.5, 1.2, 1],
    [-13, 5, 1.05, 0],
    [13.5, 2, 1.15, 1],
    [15.5, 7.5, 1.1, 0],
    [-12.5, 11.5, 1, 0],
    [12.5, 12.5, 0.95, 0],
    [-19, -14, 1.4, 0],
    [20, -15, 1.3, 0],
  ])
    tree(x, z, s, bloom ? BLOSSOM : LEAF);
  for (const [x, z, s] of [
    [-11, 1, 1],
    [-10.8, 8.2, 0.9],
    [-5.5, 9, 1.05],
    [-1, 9.6, 0.8],
    [4, 9.2, 1],
    [9, 9.4, 0.85],
    [11.2, -0.8, 0.9],
    [11, 5.4, 1],
    [-3, -9.2, 0.9],
    [5, -9.4, 1],
  ])
    bush(x, z, s);
  for (let i = 0; i < 80; i++) {
    const x = -24 + rnd(i) * 48,
      z = -17 + rnd(i + 99) * 32;
    if ((Math.abs(x) < 10.3 && z > -8.3 && z < 7.6) || (x > 9 && Math.abs(z - DOOR_Z) < 1.4))
      continue;
    kit.ball(
      scene,
      0.09,
      [x, 0.02, z],
      ["#ffffff", "#ffe066", "#ff9cc2"][i % 3],
      [1, 0.6, 1],
    ).castShadow = false;
  }
  for (const [x, z, r] of [
    [-60, -110, 45],
    [35, -125, 55],
    [110, -70, 40],
    [-120, -30, 45],
  ])
    kit.ball(scene, r, [x, -6, z], "#aee6a0", [1, 0.32, 1]).castShadow = false;
  const clouds = [
    [-30, 19, -60, 1.2],
    [5, 23, -75, 1.5],
    [38, 18, -55, 1],
    [-55, 24, -20, 1.3],
    [60, 22, -15, 1.1],
  ].map(([x, y, z, s]) => {
    const g = group(x, y, z);
    g.scale.setScalar(s * 3);
    for (const [bx, by, r] of [
      [0, 0, 1],
      [-1.1, -0.15, 0.7],
      [1.2, -0.1, 0.8],
      [0.2, 0.5, 0.75],
    ])
      kit.ball(g, r, [bx, by, 0], kit.lit("#ffffff"), [1, 0.8, 1]).castShadow = false;
    return g;
  });
  const cloudX = clouds.map((g) => g.position.x);

  const desks: Record<string, Desk> = {};
  const props: Record<string, { lid: THREE.MeshLambertMaterial; book: THREE.Object3D }> = {};
  const makeDesk = (x: number, z: number, name: string): Desk => {
    // the figure sits behind the desk, facing the room; the laptop's lid is what the room sees
    const g = group(x, 0, z),
      color = colorFor(name),
      lid = kit.own("#cdd6df");
    kit.box(g, [1.9, 0.08, 0.95], [0, 0.78, 0], "#ffffff", 0.04);
    for (const s of [-1, 1]) kit.box(g, [0.09, 0.76, 0.8], [s * 0.84, 0.38, 0], "#f1e6d3", 0.04);
    kit.box(g, [1.6, 0.46, 0.07], [0, 0.5, 0.36], "#f1e6d3", 0.03);
    kit.box(g, [1.6, 0.09, 0.08], [0, 0.62, 0.365], color, 0.03);
    kit.box(g, [0.52, 0.03, 0.34], [0, 0.835, -0.2], "#b9c4cf", 0.015);
    const screen = kit.box(g, [0.52, 0.34, 0.03], [0, 0.99, 0.01], lid, 0.015);
    screen.rotation.x = 0.28;
    kit.ball(screen, 0.035, [0, 0, 0.012], "#ffffff", [1, 1, 0.3]);
    const book = group(-0.62, 0.82, -0.05, 0.2, g);
    kit.box(book, [0.32, 0.07, 0.42], [0, 0.035, 0], color, 0.02);
    kit.box(book, [0.29, 0.045, 0.43], [0.01, 0.035, 0], "#fffaf0", 0.01);
    kit.rod(g, 0.07, 0.13, [0.62, 0.885, 0.12], "#ffffff");
    kit.ring(g, 0.04, 0.014, [0.7, 0.885, 0.12], "#ffffff");
    chair(0, -0.78, 0, color, g);
    props[name] = { lid, book };
    return { x, z: z - 0.7, yaw: 0, exit: { x: x + 1.5, z: z - 0.7 }, at: { x, z } };
  };
  for (const [role, [x, z]] of Object.entries(DESK_AT)) desks[role] = makeDesk(x, z, role);
  let guests = 0;
  const deskFor = (name: string): Desk => {
    if (!desks[name]) {
      const [x, z] = GUEST_AT[guests++ % GUEST_AT.length]; // ponytail: >4 guests share desks
      desks[name] = makeDesk(x, z, name);
    }
    return desks[name];
  };

  return {
    scene,
    kit,
    desks,
    deskFor,
    deskBusy: (role, use) => {
      const p = props[role];
      if (!p) return;
      p.lid.emissive.set(use.laptop ? "#35b6ff" : "#000000");
      p.book.visible = !use.book;
    },
    lamp,
    dusk,
    drift: (t) =>
      clouds.forEach((g, i) => {
        g.position.x = cloudX[i] + ((t * (0.5 + i * 0.1)) % 60);
      }),
    shelf: { x: SHELF_X, z: BACK, yaw: Math.PI },
    door: { x: 14, z: DOOR_Z, yaw: -Math.PI / 2, exit: { x: LANE_X, z: DOOR_Z } },
    meeting: [0, 1, -1, 2, -2].map((dx) => ({
      x: mx + dx,
      z: mz - 1.4,
      yaw: 0,
      exit: { x: LANE_X, z: mz - 1.4 },
    })), // far side: faces the room; the exit lane is right of every place
    dispose: () =>
      owned.forEach((o) => {
        o.dispose();
      }),
  };
}
