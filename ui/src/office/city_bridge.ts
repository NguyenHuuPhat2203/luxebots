import * as THREE from "three";
import { context2d, createCanvas } from "./canvas.ts";
import {
  addOwnedMesh,
  BRIDGE_DECK_Y,
  BRIDGE_Z,
  type CityBuild,
  GROUND_Y,
  noise,
  positionsGeometry,
  repeatingTexture,
  withoutShadows,
} from "./city_build.ts";

const PIER_X = 25;
const BRIDGE_END_X = 55;
const TOWER_TOP_Y: number = BRIDGE_DECK_Y + 16;
const BRIDGE_CAR_COUNT = 8;
const BRIDGE_RED = "#e2674f";
const BRIDGE_SIDES_Z = [-1.3, 1.3];
const SIDES = [-1, 1];
const CABLE_POINTS = 12;
const HANGER_SPACING = 3;
const REFLECTION_CANVAS = { width: 512, height: 64 };
const FAR_SHORE_STREAKS = 120;

export type Animation = { readonly advance: (seconds: number) => void };

export function wrap(value: number, length: number): number {
  return ((value % length) + length) % length;
}

function cableHeight(x: number): number {
  const distance = Math.abs(x);
  if (distance < PIER_X)
    return BRIDGE_DECK_Y + 1.5 + (TOWER_TOP_Y - BRIDGE_DECK_Y - 1.5) * (distance / PIER_X) ** 2;
  const share = (distance - PIER_X) / (BRIDGE_END_X - PIER_X);
  return TOWER_TOP_Y + (BRIDGE_DECK_Y + 0.5 - TOWER_TOP_Y) * share ** 1.3;
}

function cableGeometry(
  { own }: CityBuild,
  { startX, endX }: { startX: number; endX: number },
): THREE.TubeGeometry {
  const points = Array.from({ length: CABLE_POINTS + 1 }, (_, i) => {
    const x = startX + ((endX - startX) * i) / CABLE_POINTS;
    return new THREE.Vector3(x, cableHeight(x), 0);
  });
  return own(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 24, 0.14, 4));
}

function addTowers({ scene, kit }: CityBuild, beacons: readonly THREE.Material[]): void {
  for (const side of SIDES) {
    const towerX = side * PIER_X;
    for (const offsetZ of BRIDGE_SIDES_Z)
      withoutShadows(
        kit.box(
          scene,
          [0.8, TOWER_TOP_Y - GROUND_Y, 0.8],
          [towerX, (TOWER_TOP_Y + GROUND_Y) / 2, BRIDGE_Z + offsetZ],
          BRIDGE_RED,
          0.05,
        ),
      );
    for (const y of [TOWER_TOP_Y - 1.5, TOWER_TOP_Y - 8])
      withoutShadows(kit.box(scene, [0.7, 0.6, 3.4], [towerX, y, BRIDGE_Z], BRIDGE_RED, 0.05));
    const beacon = beacons[side < 0 ? 0 : 1];
    withoutShadows(kit.ball(scene, 0.35, [towerX, TOWER_TOP_Y + 0.5, BRIDGE_Z], beacon));
  }
}

function addCables(build: CityBuild): void {
  const { scene, kit } = build;
  const red = kit.material(BRIDGE_RED);
  const cables = [
    cableGeometry(build, { startX: -PIER_X, endX: PIER_X }),
    cableGeometry(build, { startX: PIER_X, endX: BRIDGE_END_X }),
    cableGeometry(build, { startX: -PIER_X, endX: -BRIDGE_END_X }),
  ];
  for (const offsetZ of BRIDGE_SIDES_Z)
    for (const geometry of cables) {
      const cable = withoutShadows(new THREE.Mesh(geometry, red));
      cable.position.set(0, 0, BRIDGE_Z + offsetZ);
      scene.add(cable);
    }
}

function addHangersAndLights(build: CityBuild): THREE.Points {
  const { scene, own } = build;
  const hangers: number[] = [];
  const lights: number[] = [];
  for (const offsetZ of BRIDGE_SIDES_Z) {
    const z = BRIDGE_Z + offsetZ;
    for (let x = -BRIDGE_END_X + HANGER_SPACING; x < BRIDGE_END_X; x += HANGER_SPACING)
      hangers.push(x, cableHeight(x), z, x, BRIDGE_DECK_Y, z);
    for (let x = -BRIDGE_END_X + HANGER_SPACING / 2; x < BRIDGE_END_X; x += HANGER_SPACING)
      lights.push(x, BRIDGE_DECK_Y + 0.3, BRIDGE_Z + offsetZ * 1.2);
  }
  const hangerMaterial = own(new THREE.LineBasicMaterial({ color: "#b94d3a" }));
  scene.add(new THREE.LineSegments(positionsGeometry(build, hangers), hangerMaterial));
  const lightGeometry = positionsGeometry(build, lights);
  const lightMaterial = own(
    new THREE.PointsMaterial({ color: "#ffd98a", size: 2.5, sizeAttenuation: false, fog: false }),
  );
  const bridgeLights = new THREE.Points(lightGeometry, lightMaterial);
  scene.add(bridgeLights);
  return bridgeLights;
}

export function addBridge(build: CityBuild, beacons: readonly THREE.Material[]): THREE.Points {
  const { scene, kit } = build;
  const deck = kit.box(
    scene,
    [2 * BRIDGE_END_X, 0.6, 3.4],
    [0, BRIDGE_DECK_Y - 0.3, BRIDGE_Z],
    "#cfd6db",
    0.05,
  );
  withoutShadows(deck);
  addTowers(build, beacons);
  addCables(build);
  return addHangersAndLights(build);
}

type BridgeCar = {
  readonly group: THREE.Group;
  readonly lane: number;
  readonly startX: number;
  readonly speed: number;
};

function addBridgeCar({ scene, kit }: CityBuild, index: number): BridgeCar {
  const lane = index % 2 ? 1 : -1;
  const group = new THREE.Group();
  const color = ["#f9d1b0", "#bfe0f5", "#f6ecd2", "#c5eedf", "#e0a58a"][index % 5];
  group.position.set(0, BRIDGE_DECK_Y, BRIDGE_Z + lane * 0.55);
  group.scale.setScalar(0.5);
  withoutShadows(kit.box(group, [3.4, 1.2, 1.5], [0, 0.6, 0], color, 0.08));
  withoutShadows(kit.box(group, [1.8, 0.8, 1.3], [-0.2 * lane, 1.5, 0], "#dfe9f2", 0.08));
  const headLight = kit.lit("#fff2b0");
  const tailLight = kit.lit("#ff5a4a");
  withoutShadows(kit.box(group, [0.1, 0.4, 1.2], [1.7 * lane, 0.7, 0], headLight, 0.02));
  withoutShadows(kit.box(group, [0.1, 0.4, 1.2], [-1.7 * lane, 0.7, 0], tailLight, 0.02));
  scene.add(group);
  return { group, lane, startX: (index * 37) % (2 * BRIDGE_END_X), speed: 4 + (index % 3) };
}

export function addBridgeCars(build: CityBuild): Animation {
  const cars = Array.from({ length: BRIDGE_CAR_COUNT }, (_, i) => addBridgeCar(build, i));
  const advance = (seconds: number): void => {
    for (const car of cars) {
      const travelled = car.startX + car.lane * seconds * car.speed + BRIDGE_END_X;
      car.group.position.x = wrap(travelled, 2 * BRIDGE_END_X) - BRIDGE_END_X;
    }
  };
  return { advance };
}

type Reflection = {
  readonly streakXs: number[];
  readonly width: number;
  readonly depth: number;
  readonly z: number;
  readonly colors: string[];
};

function reflectionCanvas({ streakXs, width, colors }: Reflection): HTMLCanvasElement {
  const canvas = createCanvas(REFLECTION_CANVAS.width, REFLECTION_CANVAS.height);
  const context = context2d(canvas);
  context.filter = "blur(1px)";
  streakXs.forEach((x, i) => {
    const color = colors[i % colors.length];
    const fade = context.createLinearGradient(0, 0, 0, REFLECTION_CANVAS.height);
    fade.addColorStop(0, `rgba(${color},0.4)`);
    fade.addColorStop(1, `rgba(${color},0)`);
    context.fillStyle = fade;
    const left = (x / width + 0.5) * REFLECTION_CANVAS.width - 0.8;
    context.fillRect(left, 0, 1.8, 16 + noise(i + 7) * 36);
  });
  return canvas;
}

function addReflection(build: CityBuild, reflection: Reflection): THREE.Mesh {
  const { width, depth, z } = reflection;
  const geometry = build.own(new THREE.PlaneGeometry(width, depth));
  const material = new THREE.MeshBasicMaterial({
    map: repeatingTexture(build, reflectionCanvas(reflection)),
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const water = addOwnedMesh(build, geometry, material);
  water.rotation.x = -Math.PI / 2;
  water.position.set(0, GROUND_Y + 0.3, z + depth / 2);
  return water;
}

export function addReflections(build: CityBuild): THREE.Mesh[] {
  return [
    addReflection(build, {
      streakXs: Array.from(
        { length: (2 * BRIDGE_END_X) / HANGER_SPACING },
        (_, i) => -BRIDGE_END_X + HANGER_SPACING / 2 + HANGER_SPACING * i,
      ),
      width: 2 * BRIDGE_END_X,
      depth: 30,
      z: BRIDGE_Z,
      colors: ["255,214,140"],
    }),
    addReflection(build, {
      streakXs: Array.from({ length: FAR_SHORE_STREAKS }, (_, i) => -350 + noise(i + 3000) * 700),
      width: 700,
      depth: 50,
      z: -335,
      colors: ["255,200,120", "170,205,240"],
    }),
  ];
}
