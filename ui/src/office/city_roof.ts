import * as THREE from "three";
import { context2d, createCanvas } from "./canvas.ts";
import {
  addOwnedMesh,
  type CityBuild,
  positionsGeometry,
  ROOF,
  ROOF_CENTER_X,
  ROOF_CENTER_Z,
  ROOF_DEPTH,
  ROOF_WIDTH,
  repeatingTexture,
  withoutShadows,
} from "./city_build.ts";
import type { Painter } from "./city_skyline.ts";

const RAIL_STEEL = "#8b98a4";
const BENCH_WOOD = "#e8b47c";
const DARK_STEEL = "#6f7f8d";
const POLE_STEEL = "#aab6c2";
const SIDES = [-1, 1];
const RAIL_POST_SPANS = 4;
const POLE_HEIGHT = 3.4;
const WIRE_HEIGHT = 3.3;
const WIRE_SAG = 0.6;
const WIRE_SEGMENTS = 11;

function concreteCanvas(): HTMLCanvasElement {
  const canvas = createCanvas(64, 64);
  const context = context2d(canvas);
  context.fillStyle = "#d9dcde";
  context.fillRect(0, 0, 64, 64);
  context.fillStyle = "#c3c8cb";
  context.fillRect(0, 0, 64, 2);
  context.fillRect(0, 0, 2, 64);
  return canvas;
}

function addDeck(build: CityBuild): void {
  const { scene, kit } = build;
  const joints = repeatingTexture(build, concreteCanvas());
  joints.repeat.set(ROOF_WIDTH / 4, ROOF_DEPTH / 4);
  const slab = kit.box(
    scene,
    [ROOF_WIDTH, 0.5, ROOF_DEPTH],
    [ROOF_CENTER_X, -0.27, ROOF_CENTER_Z],
    "#c3c8cb",
    0.08,
  );
  withoutShadows(slab).receiveShadow = true;
  const deck = addOwnedMesh(
    build,
    new THREE.PlaneGeometry(ROOF_WIDTH, ROOF_DEPTH),
    new THREE.MeshLambertMaterial({ map: joints }),
  );
  deck.receiveShadow = true;
  deck.rotation.x = -Math.PI / 2;
  deck.position.set(ROOF_CENTER_X, -0.01, ROOF_CENTER_Z);
}

function addRailing({ scene, kit, own }: CityBuild): void {
  const glass = own(
    new THREE.MeshLambertMaterial({
      color: "#cfeaff",
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
    }),
  );
  const ends = [ROOF.minZ + 0.2, ROOF.maxZ - 0.2];
  const edges = [ROOF.minX + 0.2, ROOF.maxX - 0.2];
  for (const z of ends) {
    kit.box(scene, [ROOF_WIDTH, 0.5, 0.4], [ROOF_CENTER_X, 0.25, z], "#bcc3c8", 0.05);
    withoutShadows(kit.box(scene, [ROOF_WIDTH, 0.9, 0.05], [ROOF_CENTER_X, 0.95, z], glass, 0.02));
  }
  for (const x of edges) {
    const length = ROOF_DEPTH - 0.8;
    kit.box(scene, [0.4, 0.5, length], [x, 0.25, ROOF_CENTER_Z], "#bcc3c8", 0.05);
    withoutShadows(kit.box(scene, [0.05, 0.9, length], [x, 0.95, ROOF_CENTER_Z], glass, 0.02));
  }
  for (let i = 0; i <= RAIL_POST_SPANS; i++)
    for (const z of ends) {
      const x = ROOF.minX + 0.2 + (i * (ROOF_WIDTH - 0.4)) / RAIL_POST_SPANS;
      kit.box(scene, [0.08, 1.4, 0.08], [x, 0.7, z], RAIL_STEEL, 0.02);
    }
  for (const x of edges)
    for (const z of [ROOF_CENTER_Z - 5, ROOF_CENTER_Z + 5])
      kit.box(scene, [0.08, 1.4, 0.08], [x, 0.7, z], RAIL_STEEL, 0.02);
}

export function addRoofDeck(build: CityBuild): void {
  addDeck(build);
  addRailing(build);
}

export function addLiftWalk({ scene, kit }: CityBuild, doorZ: number): void {
  kit.box(scene, [5.6, 0.1, 1.6], [12.1, 0.05, doorZ], "#d9a46a", 0.03);
  for (let i = 0; i < 6; i++)
    withoutShadows(
      kit.box(scene, [0.06, 0.012, 1.6], [9.9 + i * 0.9, 0.103, doorZ], "#b98552", 0.005),
    );
  kit.box(scene, [3.2, 3.2, 3.6], [16.5, 1.6, doorZ], "#d8dde1", 0.08);
  kit.box(scene, [3.5, 0.2, 3.9], [16.5, 3.3, doorZ], RAIL_STEEL, 0.05);
  kit.box(scene, [0.05, 2.4, 1.6], [14.87, 1.2, doorZ], DARK_STEEL, 0.02);
  for (const side of SIDES)
    kit.box(scene, [0.06, 2.3, 0.74], [14.83, 1.15, doorZ + side * 0.38], "#9fb0bf", 0.02);
  kit.box(scene, [0.06, 0.36, 1.2], [14.85, 2.8, doorZ], kit.lit("#ffe9a6"), 0.03);
}

function addPlantRoom({ scene, kit }: CityBuild, beacons: readonly THREE.Material[]): void {
  for (const x of [9.5, 11.7, 13.9]) {
    kit.box(scene, [1.9, 1, 1.2], [x, 0.5, -9], "#dfe5ea", 0.06);
    kit.rod(scene, 0.4, 0.04, [x, 1.02, -9], "#8a97a3");
  }
  for (const [offsetX, offsetZ] of [
    [-0.7, -0.7],
    [0.7, -0.7],
    [-0.7, 0.7],
    [0.7, 0.7],
  ])
    kit.rod(scene, 0.06, 2.6, [-10.5 + offsetX, 1.3, -8.2 + offsetZ], RAIL_STEEL);
  kit.rod(scene, 1.1, 1.7, [-10.5, 3.45, -8.2], "#d49a72");
  kit.rod(scene, 1.15, 0.9, [-10.5, 4.75, -8.2], "#c58760", 0.1);
  withoutShadows(kit.ball(scene, 0.12, [-10.5, 5.3, -8.2], beacons[1]));
  kit.rod(scene, 0.07, 8, [17.8, 4, -9.2], POLE_STEEL);
  for (const y of [5.5, 6.8]) kit.box(scene, [1.6, 0.05, 0.05], [17.8, y, -9.2], POLE_STEEL, 0.01);
  withoutShadows(kit.ball(scene, 0.16, [17.8, 8.1, -9.2], beacons[0]));
}

function addSeating({ scene, kit }: CityBuild): void {
  for (let i = 0; i < 4; i++) {
    const x = -11 + i * 1.95;
    const panel = new THREE.Group();
    panel.position.set(x, 0.6, 8.3);
    panel.rotation.x = 0.45;
    scene.add(panel);
    kit.box(panel, [1.7, 0.06, 1.1], [0, 0, 0], "#3a5f8f", 0.02);
    kit.box(scene, [0.08, 0.6, 0.08], [x, 0.3, 8.2], POLE_STEEL, 0.02);
  }
  kit.box(scene, [1.8, 0.08, 0.55], [13.2, 0.45, 7.4], BENCH_WOOD, 0.03);
  kit.box(scene, [1.8, 0.5, 0.06], [13.2, 0.8, 7.13], BENCH_WOOD, 0.03);
  for (const side of SIDES)
    kit.box(scene, [0.08, 0.45, 0.5], [13.2 + side * 0.8, 0.22, 7.4], DARK_STEEL, 0.02);
  for (const [x, z] of [
    [-11.5, 3.5],
    [-11.5, -4],
    [17.5, 6.5],
  ]) {
    kit.box(scene, [1.3, 0.6, 0.6], [x, 0.3, z], "#c9d2d8", 0.05);
    for (const offsetX of [-0.35, 0, 0.35])
      kit.ball(scene, 0.45, [x + offsetX, 0.95, z], "#4fc06a");
  }
}

export function addRoofFurniture(build: CityBuild, beacons: readonly THREE.Material[]): void {
  addPlantRoom(build, beacons);
  addSeating(build);
}

type Pole = { readonly x: number; readonly z: number };

function wirePoint(origin: Pole, target: Pole, share: number): THREE.Vector3 {
  return new THREE.Vector3(
    origin.x + (target.x - origin.x) * share,
    WIRE_HEIGHT - WIRE_SAG * (1 - (2 * share - 1) ** 2),
    origin.z + (target.z - origin.z) * share,
  );
}

function stringLights(
  { scene, kit }: CityBuild,
  {
    origin,
    target,
    bulb,
    wire,
  }: { origin: Pole; target: Pole; bulb: THREE.Material; wire: number[] },
): void {
  for (let i = 0; i < WIRE_SEGMENTS; i++) {
    const start = wirePoint(origin, target, i / WIRE_SEGMENTS);
    const end = wirePoint(origin, target, (i + 1) / WIRE_SEGMENTS);
    wire.push(start.x, start.y, start.z, end.x, end.y, end.z);
    if (i) withoutShadows(kit.ball(scene, 0.09, [start.x, start.y - 0.1, start.z], bulb));
  }
}

export function addStringLights(build: CityBuild): Painter {
  const { scene, kit, own } = build;
  const bulb = own(new THREE.MeshBasicMaterial({ color: "#e9e2cf" }));
  const left = ROOF.minX + 0.6;
  const back = ROOF.minZ + 0.6;
  const corner: Pole = { x: left, z: back };
  const backMiddle: Pole = { x: ROOF_CENTER_X, z: back };
  const backRight: Pole = { x: ROOF.maxX - 0.6, z: back };
  const leftMiddle: Pole = { x: left, z: 0 };
  const leftFront: Pole = { x: left, z: ROOF.maxZ - 0.6 };
  for (const { x, z } of [corner, backMiddle, backRight, leftMiddle, leftFront])
    kit.rod(scene, 0.05, POLE_HEIGHT, [x, POLE_HEIGHT / 2, z], DARK_STEEL);
  const wire: number[] = [];
  for (const [origin, target] of [
    [corner, backMiddle],
    [backMiddle, backRight],
    [corner, leftMiddle],
    [leftMiddle, leftFront],
  ])
    stringLights(build, { origin, target, bulb, wire });
  const wireMaterial = own(new THREE.LineBasicMaterial({ color: "#2b3440" }));
  scene.add(new THREE.LineSegments(positionsGeometry(build, wire), wireMaterial));
  return {
    setDusk: (isDusk: boolean): void => void bulb.color.set(isDusk ? "#ffd27a" : "#e9e2cf"),
  };
}
