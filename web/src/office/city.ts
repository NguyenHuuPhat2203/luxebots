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
  dusk: { top: "#0a1226", mid: "#1b3158", low: "#c28a5e", fog: "#3b5476" }, // the horizon glows, the haze stays blue
};
const GROUND = -60; // the city's streets, far below the roof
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
        if (rnd(k + 7) > 0.4) continue;
        g.fillStyle = ["#ffd27a", "#ffe3a0", "#ffc866", "#9fc4e8"][Math.floor(rnd(k + 70) * 4)];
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
  const fog = new THREE.Fog(0, 60, 260);
  scene.fog = fog;

  // sky
  const skyCanvas = document.createElement("canvas");
  skyCanvas.width = 4;
  skyCanvas.height = 256;
  const skyMap = new THREE.CanvasTexture(skyCanvas);
  skyMap.colorSpace = THREE.SRGBColorSpace;
  own(skyMap);
  flat(
    new THREE.SphereGeometry(400, 24, 16),
    new THREE.MeshBasicMaterial({ map: skyMap, side: THREE.BackSide, fog: false }),
  );

  // city: streets, water, a block for each window style and colour
  const streets = flat(
    new THREE.CircleGeometry(450, 48),
    new THREE.MeshLambertMaterial({ color: "#a9b4bb" }),
  );
  streets.rotation.x = -Math.PI / 2;
  streets.position.y = GROUND;
  const bay = flat(
    new THREE.PlaneGeometry(900, 120),
    new THREE.MeshLambertMaterial({ color: "#6fb4d6" }),
  );
  bay.rotation.x = -Math.PI / 2;
  bay.position.set(0, GROUND + 0.1, -190);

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
      new THREE.Mesh(own(g), [wall(color, rnd(i + 5) < 0.5 ? "tall" : "wide"), kit.mat(color)]),
    );
    mesh.position.set(x, y + h / 2, z);
    scene.add(mesh);
    return mesh;
  };
  // our tower, under the roof; then about 120 around it, lower near, taller far away
  block(CX, CZ, ROOF.x1 - ROOF.x0 - 0.4, ROOF.z1 - ROOF.z0 - 0.4, -GROUND - 0.5, 999);
  const tall: { x: number; z: number; top: number }[] = [];
  for (let xi = 0; xi < 15; xi++)
    for (let zi = 0; zi < 10; zi++) {
      const i = xi * 10 + zi,
        x = -168 + xi * 24 + (rnd(i) - 0.5) * 6,
        z = -112 + zi * 24 + (rnd(i + 400) - 0.5) * 6;
      if ((Math.abs(x - CX) < 32 && Math.abs(z - CZ) < 23) || rnd(i + 800) < 0.12) continue;
      const dist = Math.hypot(x - CX, z - CZ),
        top = dist < 80 ? 35 : dist < 120 ? 60 : 85,
        h = 8 + rnd(i + 3) ** 2 * (top - 8);
      block(x, z, 10 + Math.floor(rnd(i + 1) * 7), 10 + Math.floor(rnd(i + 2) * 7), h, i);
      tall.push({ x, z, top: GROUND + h });
    }

  // blinking red lights: the roof's mast and tower, the tallest houses, the bridge's towers
  const beacons = [0, 1].map(() => own(new THREE.MeshBasicMaterial({ color: "#ff3b3b" })));
  tall.sort((a, b) => b.top - a.top);
  tall.slice(0, 6).forEach((b, i) => {
    kit.ball(scene, 0.9, [b.x, b.top + 0.9, b.z], beacons[i % 2]);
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
  kit.ball(scene, 0.12, [-10.5, 5.3, -8.2], beacons[1]);
  kit.rod(scene, 0.07, 8, [17.8, 4, -9.2], "#aab6c2");
  for (const y of [5.5, 6.8]) kit.box(scene, [1.6, 0.05, 0.05], [17.8, y, -9.2], "#aab6c2", 0.01);
  kit.ball(scene, 0.16, [17.8, 8.1, -9.2], beacons[0]);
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

  // string lights between three poles at the front edge: on at dusk
  const bulb = own(new THREE.MeshBasicMaterial({ color: "#e9e2cf" }));
  const poles = [ROOF.x0 + 0.6, CX, ROOF.x1 - 0.6],
    wire: number[] = [];
  for (const x of poles) kit.rod(scene, 0.05, 3.4, [x, 1.7, 9], "#6f7f8d");
  const hang = (x: number, u: number): [number, number, number] => [
    x,
    3.3 - 0.6 * (1 - (2 * u - 1) ** 2),
    9,
  ];
  for (let s = 0; s < 2; s++)
    for (let k = 0; k < 12; k++) {
      const a = hang(poles[s] + ((poles[s + 1] - poles[s]) * k) / 12, k / 12),
        b = hang(poles[s] + ((poles[s + 1] - poles[s]) * (k + 1)) / 12, (k + 1) / 12);
      wire.push(...a, ...b);
      if (k) far(kit.ball(scene, 0.09, [a[0], a[1] - 0.1, a[2]], bulb));
    }
  const wireGeo = own(new THREE.BufferGeometry());
  wireGeo.setAttribute("position", new THREE.Float32BufferAttribute(wire, 3));
  scene.add(
    new THREE.LineSegments(wireGeo, own(new THREE.LineBasicMaterial({ color: "#2b3440" }))),
  );

  // far behind, over the bay: a suspension bridge; its lights come on at dusk
  const BZ = -165,
    DECK = -47,
    PIER = 55,
    END = 130,
    TOP = -8;
  far(kit.box(scene, [2 * END, 1.2, 6], [0, DECK - 0.6, BZ], "#cfd6db", 0.1));
  for (const s of [-1, 1]) {
    for (const dz of [-2.6, 2.6])
      far(
        kit.box(
          scene,
          [1.6, TOP - GROUND, 1.6],
          [s * PIER, (TOP + GROUND) / 2, BZ + dz],
          "#e2674f",
          0.1,
        ),
      );
    for (const y of [-16, -28, -40])
      far(kit.box(scene, [1.4, 1.2, 6.4], [s * PIER, y, BZ], "#e2674f", 0.1));
    kit.ball(scene, 0.6, [s * PIER, TOP + 0.9, BZ], beacons[s < 0 ? 0 : 1]);
  }
  const cableY = (x: number) => {
    const a = Math.abs(x);
    return a < PIER
      ? DECK + 3 + (TOP - DECK - 3) * (a / PIER) ** 2
      : TOP + (DECK + 1 - TOP) * ((a - PIER) / (END - PIER)) ** 1.3;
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
        0.28,
        4,
      ),
    );
  const red = kit.mat("#e2674f"),
    cables = [cable(-PIER, PIER), cable(PIER, END), cable(-PIER, -END)];
  const hangers: number[] = [],
    lights: number[] = [];
  for (const dz of [-2.6, 2.6]) {
    for (const g of cables) {
      const m = far(new THREE.Mesh(g, red));
      m.position.set(0, 0, BZ + dz);
      scene.add(m);
    }
    for (let x = -END + 6; x < END; x += 6) hangers.push(x, cableY(x), BZ + dz, x, DECK, BZ + dz);
    for (let x = -END + 3; x < END; x += 6) lights.push(x, DECK + 0.5, BZ + dz * 1.1);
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
    g.position.set(0, DECK, BZ + lane * 1.1);
    far(kit.box(g, [3.4, 1.2, 1.5], [0, 0.6, 0], color, 0.08));
    far(kit.box(g, [1.8, 0.8, 1.3], [-0.2 * lane, 1.5, 0], "#dfe9f2", 0.08));
    far(kit.box(g, [0.1, 0.4, 1.2], [1.7 * lane, 0.7, 0], kit.lit("#fff2b0"), 0.02));
    far(kit.box(g, [0.1, 0.4, 1.2], [-1.7 * lane, 0.7, 0], kit.lit("#ff5a4a"), 0.02));
    scene.add(g);
    return { g, lane, x0: (i * 37) % 260, speed: 5 + (i % 3) };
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
  disc(32, "#bcd0f0", 0.12, -1);
  disc(16, "#f3efdc", 1, 0);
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
    [-60, -24, -70, 2],
    [40, -30, -90, 2.5],
    [90, -18, -30, 2],
    [-95, -22, 10, 2.2],
    [20, -34, -130, 3],
    [-30, -40, -120, 3],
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

  const dusk = (on: boolean) => {
    const p = on ? SKY.dusk : SKY.day,
      // biome-ignore lint/style/noNonNullAssertion: a canvas that has no other context always gives a 2d one
      g = skyCanvas.getContext("2d")!,
      fade = g.createLinearGradient(0, 0, 0, 256);
    fade.addColorStop(0, p.top);
    fade.addColorStop(0.3, p.mid);
    fade.addColorStop(0.5, p.low); // the dome's equator is the horizon
    g.fillStyle = fade;
    g.fillRect(0, 0, 4, 256);
    skyMap.needsUpdate = true;
    fog.color.set(p.fog);
    (streets.material as THREE.MeshLambertMaterial).color.set(on ? "#262c34" : "#a9b4bb");
    (bay.material as THREE.MeshLambertMaterial).color.set(on ? "#1a3350" : "#6fb4d6");
    for (const m of walls.values()) m.emissive.set(on ? "#ffffff" : "#000000");
    bulb.color.set(on ? "#ffd27a" : "#e9e2cf");
    cloudMat.color.set(on ? "#6f86a8" : "#ffffff");
    sky.visible = bridgeLights.visible = on;
  };
  const blink = (t: number, shift: number) => ((t + shift) % 1.7 < 0.6 ? "#ff3b3b" : "#5a2020");
  const drift = (t: number) => {
    clouds.forEach(({ g, x }, i) => {
      g.position.x = x + 30 * Math.sin(t * (0.02 + i * 0.002));
    });
    for (const c of cars)
      c.g.position.x = ((((c.x0 + c.lane * t * c.speed + 130) % 260) + 260) % 260) - 130;
    beacons[0].color.set(blink(t, 0));
    beacons[1].color.set(blink(t, 0.85));
  };
  drift(0);
  return { dusk, drift };
}
