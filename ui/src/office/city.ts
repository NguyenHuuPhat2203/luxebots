import * as THREE from "three";
import type { Kit } from "./world";

/** Repeatable 0..1 noise: the city, the stars and the bookcase look the same on every load. */
export const rnd = (i: number) => {
  const s = Math.sin(i * 127.1) * 43758.5453;
  return s - Math.floor(s);
};

/** The outdoors: what `buildCity` hands back. `dusk` turns the evening on (the dark theme) or off;
 *  `drift` moves the clouds, the cars on the bridge and the blinking lights (`t` in seconds). */
export type City = { dusk: (on: boolean) => void; drift: (t: number) => void };

const SKY = {
  day: { top: "#58b9ff", mid: "#9fd6ff", low: "#dff3ff", fog: "#dff3ff" },
  dusk: { top: "#0a1226", mid: "#1b3158", low: "#d79a6a", fog: "#4a6f7e" }, // a warm horizon over a teal haze
};
const GROUND = -120; // the city's streets, far below the roof, and the bay's water
const BZ = -250, // the bridge's z, and the height of its deck
  DECK = -112;
const ROOF = { x0: -12.75, x1: 19.25, z0: -10.5, z1: 9.5 }; // the roof deck; the roof's top is y = 0
const CX = (ROOF.x0 + ROOF.x1) / 2,
  CZ = (ROOF.z0 + ROOF.z1) / 2;
/** Pastel facades: cream, peach, sand, mint, sky, blue-grey, terracotta. Nothing violet. */
const PASTEL = ["#f6ecd2", "#f9d1b0", "#e9d3a8", "#c5eedf", "#bfe0f5", "#a9b8c6", "#e0a58a"];
const CELL_W = 2.4, // metres of facade for one window, across and up
  CELL_H = 3.2;

/** A 4 x 4 grid of windows drawn once per kind; the `lit` one is the glow of the windows that are on. */
function windows(kind: "tall" | "wide", lit: boolean) {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  // biome-ignore lint/style/noNonNullAssertion: a canvas that has no other context always gives a 2d one
  const g = c.getContext("2d")!;
  g.fillStyle = lit ? "#000000" : "#ffffff";
  g.fillRect(0, 0, 128, 128);
  const [w, h] = kind === "tall" ? [18, 22] : [27, 13];
  for (let r = 0; r < 4; r++)
    for (let q = 0; q < 4; q++) {
      const k = (kind === "tall" ? 0 : 50) + r * 4 + q;
      if (lit) {
        // some floors fully lit, others a window here and there; warm and cool
        if (rnd(r + (kind === "tall" ? 300 : 350)) > 0.22 && rnd(k + 7) > 0.4) continue;
        g.fillStyle = ["#ffd27a", "#ffe3a0", "#ffc866", "#9fd4ee", "#ffb868"][
          Math.floor(rnd(k + 70) * 5)
        ];
      } else g.fillStyle = "#8cc4ea";
      g.fillRect(q * 32 + (32 - w) / 2, r * 32 + (32 - h) / 2, w, h);
    }
  return c;
}

export function buildCity(
  scene: THREE.Scene,
  kit: Kit,
  owned: { dispose(): void }[],
  doorZ: number,
): City {
  const own = <T extends { dispose(): void }>(o: T) => {
    owned.push(o);
    return o;
  };
  const flat = (g: THREE.BufferGeometry, m: THREE.Material, shadow = false) => {
    const mesh = new THREE.Mesh(own(g), own(m));
    mesh.receiveShadow = shadow;
    scene.add(mesh);
    return mesh;
  };
  /** Far things neither cast nor take a shadow: the one shadow map covers the roof. */
  const far = <T extends THREE.Mesh>(m: T) => {
    m.castShadow = m.receiveShadow = false;
    return m;
  };
  const texture = (c: HTMLCanvasElement) => {
    const t = own(new THREE.CanvasTexture(c));
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  };
  const fog = new THREE.Fog(0, 150, 560);
  scene.fog = fog;

  // sky
  const skyCanvas = document.createElement("canvas");
  skyCanvas.width = 4;
  skyCanvas.height = 256;
  const skyMap = new THREE.CanvasTexture(skyCanvas);
  skyMap.colorSpace = THREE.SRGBColorSpace;
  own(skyMap);
  // the dome takes no depth and is drawn first: houses past its radius still show
  const dome = flat(
    new THREE.SphereGeometry(400, 24, 16),
    new THREE.MeshBasicMaterial({
      map: skyMap,
      side: THREE.BackSide,
      fog: false,
      depthWrite: false,
    }),
  );
  dome.renderOrder = -1;

  // city: streets, water, a block for each window style and colour
  const roads = document.createElement("canvas");
  roads.width = roads.height = 128;
  // biome-ignore lint/style/noNonNullAssertion: a canvas that has no other context always gives a 2d one
  const rg = roads.getContext("2d")!;
  rg.fillStyle = "#ffffff"; // a block of the grid; its streets are on its edges
  rg.fillRect(0, 0, 128, 128);
  rg.fillStyle = "#6f7880";
  for (const [x, y, w, h] of [
    [0, 0, 128, 12],
    [0, 116, 128, 12],
    [0, 0, 12, 128],
    [116, 0, 12, 128],
  ])
    rg.fillRect(x, y, w, h);
  const grid = texture(roads);
  grid.repeat.set(38, 24); // 24 metres a tile: the houses stand in the tiles
  const streets = flat(
    new THREE.PlaneGeometry(912, 576), // from the bay's near shore (z = -124) to the south
    new THREE.MeshLambertMaterial({ color: "#b9c3c9", map: grid }),
  );
  streets.rotation.x = -Math.PI / 2;
  streets.position.set(12, GROUND, 164);
  const bay = flat(
    new THREE.PlaneGeometry(1400, 300),
    new THREE.MeshLambertMaterial({ color: "#6fb4d6" }),
  );
  bay.rotation.x = -Math.PI / 2;
  bay.position.set(0, GROUND + 0.1, -274);
  const shore = flat(
    new THREE.PlaneGeometry(1400, 120),
    new THREE.MeshLambertMaterial({ color: "#9aa7b0" }),
  );
  shore.rotation.x = -Math.PI / 2;
  shore.position.set(0, GROUND + 0.2, -400);

  const maps = {
    tall: [texture(windows("tall", false)), texture(windows("tall", true))],
    wide: [texture(windows("wide", false)), texture(windows("wide", true))],
  };
  const walls = new Map<string, THREE.MeshLambertMaterial>();
  const wall = (color: string, kind: "tall" | "wide") => {
    const key = color + kind;
    let m = walls.get(key);
    if (!m) {
      m = own(
        new THREE.MeshLambertMaterial({
          color,
          map: maps[kind][0],
          emissiveMap: maps[kind][1],
          emissive: "#000000", // white at dusk: the lit windows glow
        }),
      );
      walls.set(key, m);
    }
    return m;
  };
  /** A box on the streets, `h` tall, with a window grid on its sides (the UVs count windows, so a
   *  wider house gets more of them) and a plain roof. */
  const block = (x: number, z: number, w: number, d: number, h: number, i: number, y = GROUND) => {
    const g = new THREE.BoxGeometry(w, h, d);
    const uv = g.getAttribute("uv") as THREE.BufferAttribute;
    const shift = rnd(i + 9);
    for (let k = 0; k < uv.count; k++) {
      const face = Math.floor(k / 4);
      if (face === 2 || face === 3) continue;
      uv.setXY(
        k,
        (uv.getX(k) * (face < 2 ? d : w)) / (4 * CELL_W) + shift,
        (uv.getY(k) * h) / (4 * CELL_H),
      );
    }
    g.clearGroups(); // sides, roof; no bottom
    g.addGroup(0, 12, 0);
    g.addGroup(12, 6, 1);
    g.addGroup(24, 12, 0);
    const color = PASTEL[Math.floor(rnd(i + 4) * PASTEL.length)];
    const mesh = far(
      new THREE.Mesh(own(g), [wall(color, rnd(i + 5) < 0.5 ? "tall" : "wide"), kit.mat("#9aa5ae")]),
    );
    mesh.position.set(x, y + h / 2, z);
    scene.add(mesh);
    if (i < 900 && rnd(i + 11) < 0.75) {
      // a rooftop box or tank on the grey roof
      const top = y + h,
        at = [x + (rnd(i + 12) - 0.5) * w * 0.5, z + (rnd(i + 13) - 0.5) * d * 0.5];
      if (rnd(i + 14) < 0.3) far(kit.rod(scene, 1, 2.4, [at[0], top + 1.2, at[1]], "#d49a72"));
      else far(kit.box(scene, [3, 1.4, 2.2], [at[0], top + 0.7, at[1]], "#cfd6db", 0.05));
    }
    return mesh;
  };
  // our tower, under the roof; then about 120 around it, lower near, taller far away
  block(CX, CZ, ROOF.x1 - ROOF.x0 - 0.4, ROOF.z1 - ROOF.z0 - 0.4, -GROUND - 0.5, 999);
  // The ring near the roof is lower than the roof, with a street's gap past the parapet; the
  // sightline from the default camera to the bridge stays clear (lower the further back); the
  // tall towers stand to the sides, where they only show as a skyline when you orbit.
  const tall: { x: number; z: number; top: number }[] = [];
  for (let xi = 0; xi < 17; xi++)
    for (let zi = 0; zi < 10; zi++) {
      const i = xi * 10 + zi,
        x = -192 + xi * 24 + (rnd(i) - 0.5) * 6,
        z = -112 + zi * 24 + (rnd(i + 400) - 0.5) * 6,
        w = 10 + Math.floor(rnd(i + 1) * 7),
        d = 10 + Math.floor(rnd(i + 2) * 7),
        gap = Math.hypot(
          Math.max(0, Math.abs(x - CX) - w / 2 - (ROOF.x1 - ROOF.x0) / 2),
          Math.max(0, Math.abs(z - CZ) - d / 2 - (ROOF.z1 - ROOF.z0) / 2),
        );
      if (gap < 12 || rnd(i + 800) < 0.12) continue;
      const side = gap > 40 && Math.abs(x - CX) > 45 + 0.35 * (30 - z),
        top =
          (side ? 25 : Math.min(-14, DECK + 0.496 * (z - BZ) - 10)) -
          (side ? 0 : rnd(i + 3) ** 2 * 6),
        h = side ? 8 + rnd(i + 3) ** 1.5 * (top - GROUND - 8) : Math.max(8, top - GROUND);
      block(x, z, w, d, h, i);
      tall.push({ x, z, top: GROUND + h });
    }
  // the far shore, across the bay: a low skyline in the haze, no shadows, lit windows at dusk
  for (let n = 0; n < 72; n++)
    block(
      -380 + (n >> 1) * 21 + (rnd(n + 2000) - 0.5) * 8,
      -350 - (n % 2) * 34 + (rnd(n + 2100) - 0.5) * 10,
      12 + Math.floor(rnd(n + 2200) * 8),
      12 + Math.floor(rnd(n + 2300) * 8),
      14 + rnd(n + 2400) ** 2 * 40,
      2000 + n,
    );
  // blinking red lights: the roof's mast and tower, the tallest houses, the bridge's towers
  const beacons = [0, 1].map(() => own(new THREE.MeshBasicMaterial({ color: "#ff3b3b" })));
  tall.sort((a, b) => b.top - a.top);
  tall.slice(0, 6).forEach((b, i) => {
    far(kit.ball(scene, 0.9, [b.x, b.top + 0.9, b.z], beacons[i % 2]));
  });

  // the roof deck: concrete with joints, a low wall, a glass rail
  const concrete = document.createElement("canvas");
  concrete.width = concrete.height = 64;
  // biome-ignore lint/style/noNonNullAssertion: a canvas that has no other context always gives a 2d one
  const cg = concrete.getContext("2d")!;
  cg.fillStyle = "#d9dcde";
  cg.fillRect(0, 0, 64, 64);
  cg.fillStyle = "#c3c8cb";
  cg.fillRect(0, 0, 64, 2);
  cg.fillRect(0, 0, 2, 64);
  const joints = texture(concrete);
  const rw = ROOF.x1 - ROOF.x0,
    rd = ROOF.z1 - ROOF.z0;
  joints.repeat.set(rw / 4, rd / 4);
  far(kit.box(scene, [rw, 0.5, rd], [CX, -0.27, CZ], "#c3c8cb", 0.08)).receiveShadow = true;
  const deck = flat(
    new THREE.PlaneGeometry(rw, rd),
    new THREE.MeshLambertMaterial({ map: joints }),
    true,
  );
  deck.rotation.x = -Math.PI / 2;
  deck.position.set(CX, -0.01, CZ);
  const glass = own(
    new THREE.MeshLambertMaterial({
      color: "#cfeaff",
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
    }),
  );
  for (const z of [ROOF.z0 + 0.2, ROOF.z1 - 0.2]) {
    kit.box(scene, [rw, 0.5, 0.4], [CX, 0.25, z], "#bcc3c8", 0.05);
    far(kit.box(scene, [rw, 0.9, 0.05], [CX, 0.95, z], glass, 0.02));
  }
  for (const x of [ROOF.x0 + 0.2, ROOF.x1 - 0.2]) {
    kit.box(scene, [0.4, 0.5, rd - 0.8], [x, 0.25, CZ], "#bcc3c8", 0.05);
    far(kit.box(scene, [0.05, 0.9, rd - 0.8], [x, 0.95, CZ], glass, 0.02));
  }
  for (let i = 0; i <= 4; i++)
    for (const z of [ROOF.z0 + 0.2, ROOF.z1 - 0.2])
      kit.box(
        scene,
        [0.08, 1.4, 0.08],
        [ROOF.x0 + 0.2 + (i * (rw - 0.4)) / 4, 0.7, z],
        "#8b98a4",
        0.02,
      );
  for (const x of [ROOF.x0 + 0.2, ROOF.x1 - 0.2])
    for (const z of [CZ - 5, CZ + 5])
      kit.box(scene, [0.08, 1.4, 0.08], [x, 0.7, z], "#8b98a4", 0.02);

  // the wooden walk from the office door to the lift hut; the visitors come out of the hut
  kit.box(scene, [5.6, 0.1, 1.6], [12.1, 0.05, doorZ], "#d9a46a", 0.03);
  for (let i = 0; i < 6; i++)
    far(kit.box(scene, [0.06, 0.012, 1.6], [9.9 + i * 0.9, 0.103, doorZ], "#b98552", 0.005));
  kit.box(scene, [3.2, 3.2, 3.6], [16.5, 1.6, doorZ], "#d8dde1", 0.08);
  kit.box(scene, [3.5, 0.2, 3.9], [16.5, 3.3, doorZ], "#8b98a4", 0.05);
  kit.box(scene, [0.05, 2.4, 1.6], [14.87, 1.2, doorZ], "#6f7f8d", 0.02);
  for (const s of [-1, 1])
    kit.box(scene, [0.06, 2.3, 0.74], [14.83, 1.15, doorZ + s * 0.38], "#9fb0bf", 0.02);
  kit.box(scene, [0.06, 0.36, 1.2], [14.85, 2.8, doorZ], kit.lit("#ffe9a6"), 0.03);

  // things on the roof: air conditioners, a water tower, a mast, solar panels, a bench, planters
  for (const x of [9.5, 11.7, 13.9]) {
    kit.box(scene, [1.9, 1, 1.2], [x, 0.5, -9], "#dfe5ea", 0.06);
    kit.rod(scene, 0.4, 0.04, [x, 1.02, -9], "#8a97a3");
  }
  for (const [dx, dz] of [
    [-0.7, -0.7],
    [0.7, -0.7],
    [-0.7, 0.7],
    [0.7, 0.7],
  ])
    kit.rod(scene, 0.06, 2.6, [-10.5 + dx, 1.3, -8.2 + dz], "#8b98a4");
  kit.rod(scene, 1.1, 1.7, [-10.5, 3.45, -8.2], "#d49a72");
  kit.rod(scene, 1.15, 0.9, [-10.5, 4.75, -8.2], "#c58760", 0.1);
  far(kit.ball(scene, 0.12, [-10.5, 5.3, -8.2], beacons[1]));
  kit.rod(scene, 0.07, 8, [17.8, 4, -9.2], "#aab6c2");
  for (const y of [5.5, 6.8]) kit.box(scene, [1.6, 0.05, 0.05], [17.8, y, -9.2], "#aab6c2", 0.01);
  far(kit.ball(scene, 0.16, [17.8, 8.1, -9.2], beacons[0]));
  for (let i = 0; i < 4; i++) {
    const x = -11 + i * 1.95,
      panel = new THREE.Group();
    panel.position.set(x, 0.6, 8.3);
    panel.rotation.x = 0.45;
    scene.add(panel);
    kit.box(panel, [1.7, 0.06, 1.1], [0, 0, 0], "#3a5f8f", 0.02);
    kit.box(scene, [0.08, 0.6, 0.08], [x, 0.3, 8.2], "#aab6c2", 0.02);
  }
  kit.box(scene, [1.8, 0.08, 0.55], [13.2, 0.45, 7.4], "#e8b47c", 0.03);
  kit.box(scene, [1.8, 0.5, 0.06], [13.2, 0.8, 7.13], "#e8b47c", 0.03);
  for (const s of [-1, 1])
    kit.box(scene, [0.08, 0.45, 0.5], [13.2 + s * 0.8, 0.22, 7.4], "#6f7f8d", 0.02);
  for (const [x, z] of [
    [-11.5, 3.5],
    [-11.5, -4],
    [17.5, 6.5],
  ]) {
    kit.box(scene, [1.3, 0.6, 0.6], [x, 0.3, z], "#c9d2d8", 0.05);
    for (const dx of [-0.35, 0, 0.35]) kit.ball(scene, 0.45, [x + dx, 0.95, z], "#4fc06a");
  }

  // string lights on poles along the left edge and the back edge (behind the office wall), never
  // across the view of the desks; on at dusk
  const bulb = own(new THREE.MeshBasicMaterial({ color: "#e9e2cf" }));
  const px = ROOF.x0 + 0.6,
    pz = ROOF.z0 + 0.6,
    poles = [
      [px, pz],
      [CX, pz],
      [ROOF.x1 - 0.6, pz],
      [px, 0],
      [px, ROOF.z1 - 0.6],
    ],
    wire: number[] = [];
  for (const [x, z] of poles) kit.rod(scene, 0.05, 3.4, [x, 1.7, z], "#6f7f8d");
  const hang = (a: number[], b: number[], u: number): [number, number, number] => [
    a[0] + (b[0] - a[0]) * u,
    3.3 - 0.6 * (1 - (2 * u - 1) ** 2),
    a[1] + (b[1] - a[1]) * u,
  ];
  for (const [i, j] of [
    [0, 1],
    [1, 2],
    [0, 3],
    [3, 4],
  ])
    for (let k = 0; k < 11; k++) {
      const a = hang(poles[i], poles[j], k / 11),
        b = hang(poles[i], poles[j], (k + 1) / 11);
      wire.push(...a, ...b);
      if (k) far(kit.ball(scene, 0.09, [a[0], a[1] - 0.1, a[2]], bulb));
    }
  const wireGeo = own(new THREE.BufferGeometry());
  wireGeo.setAttribute("position", new THREE.Float32BufferAttribute(wire, 3));
  scene.add(
    new THREE.LineSegments(wireGeo, own(new THREE.LineBasicMaterial({ color: "#2b3440" }))),
  );

  // across the bay: a suspension bridge, small and far; its lights come on at dusk
  const PIER = 25,
    END = 55,
    TOP = DECK + 16;
  far(kit.box(scene, [2 * END, 0.6, 3.4], [0, DECK - 0.3, BZ], "#cfd6db", 0.05));
  for (const s of [-1, 1]) {
    for (const dz of [-1.3, 1.3])
      far(
        kit.box(
          scene,
          [0.8, TOP - GROUND, 0.8],
          [s * PIER, (TOP + GROUND) / 2, BZ + dz],
          "#e2674f",
          0.05,
        ),
      );
    for (const y of [TOP - 1.5, TOP - 8])
      far(kit.box(scene, [0.7, 0.6, 3.4], [s * PIER, y, BZ], "#e2674f", 0.05));
    far(kit.ball(scene, 0.35, [s * PIER, TOP + 0.5, BZ], beacons[s < 0 ? 0 : 1]));
  }
  const cableY = (x: number) => {
    const a = Math.abs(x);
    return a < PIER
      ? DECK + 1.5 + (TOP - DECK - 1.5) * (a / PIER) ** 2
      : TOP + (DECK + 0.5 - TOP) * ((a - PIER) / (END - PIER)) ** 1.3;
  };
  const cable = (from: number, to: number) =>
    own(
      new THREE.TubeGeometry(
        new THREE.CatmullRomCurve3(
          Array.from({ length: 13 }, (_, k) => {
            const x = from + ((to - from) * k) / 12;
            return new THREE.Vector3(x, cableY(x), 0);
          }),
        ),
        24,
        0.14,
        4,
      ),
    );
  const red = kit.mat("#e2674f"),
    cables = [cable(-PIER, PIER), cable(PIER, END), cable(-PIER, -END)];
  const hangers: number[] = [],
    lights: number[] = [];
  for (const dz of [-1.3, 1.3]) {
    for (const g of cables) {
      const m = far(new THREE.Mesh(g, red));
      m.position.set(0, 0, BZ + dz);
      scene.add(m);
    }
    for (let x = -END + 3; x < END; x += 3) hangers.push(x, cableY(x), BZ + dz, x, DECK, BZ + dz);
    for (let x = -END + 1.5; x < END; x += 3) lights.push(x, DECK + 0.3, BZ + dz * 1.2);
  }
  const hangerGeo = own(new THREE.BufferGeometry());
  hangerGeo.setAttribute("position", new THREE.Float32BufferAttribute(hangers, 3));
  scene.add(
    new THREE.LineSegments(hangerGeo, own(new THREE.LineBasicMaterial({ color: "#b94d3a" }))),
  );
  const lightGeo = own(new THREE.BufferGeometry());
  lightGeo.setAttribute("position", new THREE.Float32BufferAttribute(lights, 3));
  const bridgeLights = new THREE.Points(
    lightGeo,
    own(
      new THREE.PointsMaterial({ color: "#ffd98a", size: 2.5, sizeAttenuation: false, fog: false }),
    ),
  );
  scene.add(bridgeLights);
  const cars = Array.from({ length: 8 }, (_, i) => {
    const lane = i % 2 ? 1 : -1,
      g = new THREE.Group(),
      color = ["#f9d1b0", "#bfe0f5", "#f6ecd2", "#c5eedf", "#e0a58a"][i % 5];
    g.position.set(0, DECK, BZ + lane * 0.55);
    g.scale.setScalar(0.5);
    far(kit.box(g, [3.4, 1.2, 1.5], [0, 0.6, 0], color, 0.08));
    far(kit.box(g, [1.8, 0.8, 1.3], [-0.2 * lane, 1.5, 0], "#dfe9f2", 0.08));
    far(kit.box(g, [0.1, 0.4, 1.2], [1.7 * lane, 0.7, 0], kit.lit("#fff2b0"), 0.02));
    far(kit.box(g, [0.1, 0.4, 1.2], [-1.7 * lane, 0.7, 0], kit.lit("#ff5a4a"), 0.02));
    scene.add(g);
    return { g, lane, x0: (i * 37) % (2 * END), speed: 4 + (i % 3) };
  });

  // stars and the moon, for the evening
  const stars = new Float32Array(260 * 3);
  for (let i = 0; i < 260; i++) {
    const phi = rnd(i) * Math.PI * 2,
      up = 0.05 + rnd(i + 300) * 0.95,
      r = 340,
      flatR = Math.sqrt(1 - up * up) * r;
    stars.set([Math.cos(phi) * flatR, up * r, Math.sin(phi) * flatR], i * 3);
  }
  const starGeo = own(new THREE.BufferGeometry());
  starGeo.setAttribute("position", new THREE.BufferAttribute(stars, 3));
  const sky = new THREE.Group();
  sky.add(
    new THREE.Points(
      starGeo,
      own(
        new THREE.PointsMaterial({
          color: "#fff3d6",
          size: 2,
          sizeAttenuation: false,
          fog: false,
          depthWrite: false,
        }),
      ),
    ),
  );
  const moon = new THREE.Group();
  moon.position.set(-136, 170, -262);
  moon.lookAt(0, 0, 0);
  const disc = (r: number, color: string, opacity: number, z: number) => {
    const m = new THREE.Mesh(
      own(new THREE.CircleGeometry(r, 32)),
      own(
        new THREE.MeshBasicMaterial({
          color,
          fog: false,
          transparent: opacity < 1,
          opacity,
          depthWrite: false,
        }),
      ),
    );
    m.position.z = z;
    moon.add(m);
  };
  disc(44, "#bcd0f0", 0.12, -1);
  disc(22, "#f3efdc", 1, 0);
  sky.add(moon);
  scene.add(sky);

  // clouds: a few high, a few low among the towers
  const cloudMat = own(new THREE.MeshBasicMaterial({ color: "#ffffff" }));
  const clouds = [
    [-30, 19, -60, 1.2],
    [5, 23, -75, 1.5],
    [38, 18, -55, 1],
    [-55, 24, -20, 1.3],
    [60, 22, -15, 1.1],
    [-50, -10, -90, 1.4],
    [20, -8, -105, 1.8],
    [70, -12, -85, 1.3],
    [-95, -22, 10, 2.2],
    [90, -30, -30, 2],
  ].map(([x, y, z, s]) => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.scale.setScalar(s * 3);
    scene.add(g);
    for (const [bx, by, r] of [
      [0, 0, 1],
      [-1.1, -0.15, 0.7],
      [1.2, -0.1, 0.8],
      [0.2, 0.5, 0.75],
    ])
      far(kit.ball(g, r, [bx, by, 0], cloudMat, [1, 0.8, 1]));
    return { g, x };
  });

  // streets: warm lamps along every street, and the lights of cars driving along them; dusk only
  const rx = Array.from({ length: 16 }, (_, k) => -180 + 24 * k), // streets running along z
    rz = Array.from({ length: 9 }, (_, k) => -100 + 24 * k); // streets running along x
  const lampPts: number[] = [];
  for (const z of rz) for (let x = -180; x <= 180; x += 6) lampPts.push(x, GROUND + 1.2, z);
  for (const x of rx) for (let z = -100; z <= 104; z += 6) lampPts.push(x, GROUND + 1.2, z);
  const lampGeo = own(new THREE.BufferGeometry());
  lampGeo.setAttribute("position", new THREE.Float32BufferAttribute(lampPts, 3));
  const lamps = new THREE.Points(
    lampGeo,
    own(new THREE.PointsMaterial({ color: "#ffb15e", size: 2.8, sizeAttenuation: false })),
  );
  scene.add(lamps);
  const N = 28,
    carPos = new Float32Array(N * 6),
    carCol = new Float32Array(N * 6);
  const carLanes = Array.from({ length: N }, (_, i) => {
    const dir = i % 4 < 2 ? 1 : -1,
      alongZ = i % 2 === 1;
    carCol.set([1, 0.95, 0.75, 1, 0.25, 0.2], i * 6); // a head light and a tail light
    return {
      alongZ,
      dir,
      fixed: (alongZ ? rx[(i * 5) % rx.length] : rz[(i * 3) % rz.length]) + dir * 1.6,
      speed: 6 + (i % 5) * 2,
      phase: rnd(i + 60) * 360,
    };
  });
  const carGeo = own(new THREE.BufferGeometry());
  const carAttr = new THREE.BufferAttribute(carPos, 3);
  carGeo.setAttribute("position", carAttr);
  carGeo.setAttribute("color", new THREE.BufferAttribute(carCol, 3));
  const traffic = new THREE.Points(
    carGeo,
    own(new THREE.PointsMaterial({ size: 3, sizeAttenuation: false, vertexColors: true })),
  );
  traffic.frustumCulled = false; // its bounds are those of the first frame
  scene.add(traffic);

  // soft streaks on the water under the bridge's lights and the far shore's windows (dusk)
  const streak = (xs: number[], width: number, depth: number, z: number, cols: string[]) => {
    const c = document.createElement("canvas");
    c.width = 512;
    c.height = 64;
    // biome-ignore lint/style/noNonNullAssertion: a canvas that has no other context always gives a 2d one
    const g = c.getContext("2d")!;
    g.filter = "blur(1px)"; // soft edges
    xs.forEach((x, n) => {
      const col = cols[n % cols.length],
        fade = g.createLinearGradient(0, 0, 0, 64);
      fade.addColorStop(0, `rgba(${col},0.4)`); // the top of the canvas is the far end
      fade.addColorStop(1, `rgba(${col},0)`);
      g.fillStyle = fade;
      g.fillRect((x / width + 0.5) * 512 - 0.8, 0, 1.8, 16 + rnd(n + 7) * 36);
    });
    const m = new THREE.Mesh(
      own(new THREE.PlaneGeometry(width, depth)),
      own(
        new THREE.MeshBasicMaterial({
          map: texture(c),
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      ),
    );
    m.rotation.x = -Math.PI / 2;
    m.position.set(0, GROUND + 0.3, z + depth / 2);
    scene.add(m);
    return m;
  };
  const reflections = [
    streak(
      Array.from({ length: (2 * END) / 3 }, (_, k) => -END + 1.5 + 3 * k),
      2 * END,
      30,
      BZ,
      ["255,214,140"],
    ),
    streak(
      Array.from({ length: 120 }, (_, n) => -350 + rnd(n + 3000) * 700),
      700,
      50,
      -335,
      ["255,200,120", "170,205,240"],
    ),
  ];

  const dusk = (on: boolean) => {
    const p = on ? SKY.dusk : SKY.day,
      // biome-ignore lint/style/noNonNullAssertion: a canvas that has no other context always gives a 2d one
      g = skyCanvas.getContext("2d")!,
      fade = g.createLinearGradient(0, 0, 0, 128);
    fade.addColorStop(0, p.top);
    fade.addColorStop(0.6, p.mid);
    fade.addColorStop(0.92, p.low); // the dome's equator is the horizon
    fade.addColorStop(1, p.fog);
    g.fillStyle = fade;
    g.fillRect(0, 0, 4, 128);
    g.fillStyle = p.fog; // below the horizon
    g.fillRect(0, 128, 4, 128);
    skyMap.needsUpdate = true;
    fog.color.set(p.fog);
    (streets.material as THREE.MeshLambertMaterial).color.set(on ? "#5b6d88" : "#b9c3c9");
    (bay.material as THREE.MeshLambertMaterial).color.set(on ? "#12394f" : "#6fb4d6");
    (shore.material as THREE.MeshLambertMaterial).color.set(on ? "#2f3a4c" : "#9aa7b0");
    for (const m of walls.values()) m.emissive.set(on ? "#ffffff" : "#000000");
    bulb.color.set(on ? "#ffd27a" : "#e9e2cf");
    for (const c of clouds) c.g.visible = !on;
    sky.visible = bridgeLights.visible = lamps.visible = traffic.visible = on;
    for (const m of reflections) m.visible = on;
  };
  const wrap = (v: number, len: number) => ((v % len) + len) % len;
  const beaconOn = new THREE.Color("#ff3b3b"),
    beaconOff = new THREE.Color("#5a2020");
  const drift = (t: number) => {
    for (let i = 0; i < clouds.length; i++)
      clouds[i].g.position.x = clouds[i].x + 30 * Math.sin(t * (0.02 + i * 0.002));
    for (const c of cars) c.g.position.x = wrap(c.x0 + c.lane * t * c.speed + END, 2 * END) - END;
    for (let i = 0; i < N; i++) {
      const c = carLanes[i],
        along = c.alongZ
          ? -100 + wrap(c.phase + c.dir * t * c.speed, 204)
          : -180 + wrap(c.phase + c.dir * t * c.speed, 360),
        tail = along - c.dir * 2.5,
        o = i * 6;
      carPos[o] = c.alongZ ? c.fixed : along; // the head light
      carPos[o + 1] = carPos[o + 4] = GROUND + 0.6;
      carPos[o + 2] = c.alongZ ? along : c.fixed;
      carPos[o + 3] = c.alongZ ? c.fixed : tail; // the tail light
      carPos[o + 5] = c.alongZ ? tail : c.fixed;
    }
    carAttr.needsUpdate = true;
    beacons[0].color.copy(t % 1.7 < 0.6 ? beaconOn : beaconOff);
    beacons[1].color.copy((t + 0.85) % 1.7 < 0.6 ? beaconOn : beaconOff);
  };
  drift(0);
  return { dusk, drift };
}
