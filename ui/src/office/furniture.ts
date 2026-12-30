import * as THREE from "three";
import { colorFor } from "./colors.ts";
import {
  DESK_POSITIONS,
  type DeskSpot,
  type FloorPoint,
  GUEST_DESK_POSITIONS,
  MEETING_TABLE,
} from "./floor_plan.ts";
import type { Kit, Vec3Tuple } from "./kit.ts";

export type OfficeBuild = {
  readonly scene: THREE.Scene;
  readonly kit: Kit;
  readonly owned: { dispose(): void }[];
};

export type DeskActivity = { readonly isLaptopOpen: boolean; readonly isBookOpen: boolean };

export type Desks = {
  readonly desks: Record<string, DeskSpot>;
  readonly deskFor: (name: string) => DeskSpot;
  readonly setDeskActivity: (role: string, activity: DeskActivity) => void;
};

export const WOOD = "#e8b47c";
const CHAIR_STEEL = "#aab6c2";
const SOFA_MINT = "#7fd6c2";
const SIDES = [-1, 1];
const PLANT_LEAVES = 7;
const SEAT_BEHIND_DESK_Z = 0.7;
const DESK_EXIT_X = 1.5;

export function addGroup(
  parent: THREE.Object3D,
  position: Vec3Tuple,
  yaw: number = 0,
): THREE.Group {
  const group = new THREE.Group();
  group.position.set(...position);
  group.rotation.y = yaw;
  parent.add(group);
  return group;
}

function addPlant(
  kit: Kit,
  parent: THREE.Object3D,
  { position, scale = 1 }: { position: Vec3Tuple; scale?: number },
): void {
  const plant = addGroup(parent, position);
  plant.scale.setScalar(scale);
  kit.rod(plant, 0.2, 0.42, [0, 0.21, 0], "#ff9f6b", 0.27);
  kit.rod(plant, 0.29, 0.07, [0, 0.42, 0], "#ffb489");
  for (let i = 0; i < PLANT_LEAVES; i++) {
    const leaf = addGroup(plant, [0, 0.42, 0], i * 0.9);
    leaf.rotation.z = i ? 0.55 : 0;
    kit.ball(leaf, 0.42, [0, 0.4, 0], i % 2 ? "#3fbf7a" : "#58d48d", [0.3, 1, 0.12]);
  }
}

function addChair(
  kit: Kit,
  parent: THREE.Object3D,
  { x, z, yaw, color }: { x: number; z: number; yaw: number; color: string },
): void {
  const chair = addGroup(parent, [x, 0, z], yaw);
  kit.rod(chair, 0.3, 0.05, [0, 0.03, 0], CHAIR_STEEL);
  kit.rod(chair, 0.05, 0.4, [0, 0.24, 0], CHAIR_STEEL);
  kit.box(chair, [0.64, 0.13, 0.6], [0, 0.46, 0], color, 0.06);
  kit.box(chair, [0.64, 0.66, 0.13], [0, 0.86, -0.29], color, 0.06);
}

export function addLounge({ scene, kit }: OfficeBuild): void {
  kit.box(scene, [0.95, 0.42, 2.7], [-8.35, 0.25, 2.9], SOFA_MINT, 0.14);
  kit.box(scene, [0.32, 0.9, 2.7], [-8.68, 0.5, 2.9], SOFA_MINT, 0.14);
  for (const side of SIDES) {
    kit.box(scene, [0.95, 0.62, 0.3], [-8.35, 0.34, 2.9 + side * 1.35], "#6ccab5", 0.13);
    kit.box(scene, [0.7, 0.16, 1.1], [-8.25, 0.5, 2.9 + side * 0.57], "#a5e6d6", 0.07);
    kit.box(scene, [0.05, 0.7, 0.9], [-8.97, 1.75, 2.9 + side * 0.6], "#ffffff", 0.03);
    kit.box(
      scene,
      [0.06, 0.54, 0.74],
      [-8.96, 1.75, 2.9 + side * 0.6],
      side < 0 ? "#ffd36b" : "#8fd0ff",
      0.03,
    );
  }
  kit.ball(scene, 0.24, [-8.4, 0.72, 2.1], "#ffc531", [1, 0.8, 1]);
  kit.rod(scene, 0.32, 0.5, [-8.3, 0.25, 0.75], "#ffffff");
  addPlant(kit, scene, { position: [-8.3, 0.5, 0.75], scale: 0.6 });
}

export function addMeetingTable({ scene, kit }: OfficeBuild): void {
  const { x, z } = MEETING_TABLE;
  kit.rod(scene, 2.6, 0.03, [x, 0.015, z], "#bfe6ff");
  kit.rod(scene, 2.15, 0.04, [x, 0.02, z], "#d9f1ff");
  kit.rod(scene, 0.5, 0.06, [x, 0.03, z], "#d9c8ab");
  kit.rod(scene, 0.12, 0.74, [x, 0.4, z], "#d9c8ab");
  kit.rod(scene, 1.05, 0.09, [x, 0.8, z], "#ffffff");
  addPlant(kit, scene, { position: [x, 0.84, z], scale: 0.5 });
  addChair(kit, scene, { x: x - 1.5, z, yaw: Math.PI / 2, color: SOFA_MINT });
  addChair(kit, scene, { x: x + 1.5, z, yaw: -Math.PI / 2, color: SOFA_MINT });
  addChair(kit, scene, { x, z: z + 1.5, yaw: Math.PI, color: SOFA_MINT });
}

export function addCorners({ scene, kit }: OfficeBuild): void {
  addPlant(kit, scene, { position: [-8.4, 0, 6] });
  addPlant(kit, scene, { position: [8.5, 0, 6] });
  kit.rod(scene, 0.22, 0.05, [8.55, 0.03, -6.55], CHAIR_STEEL);
  kit.rod(scene, 0.03, 1.7, [8.55, 0.85, -6.55], CHAIR_STEEL);
  kit.rod(scene, 0.3, 0.36, [8.55, 1.82, -6.55], kit.lit("#fff0bd"), 0.18);
  kit.rod(scene, 0.2, 0.46, [8.6, 0.23, -1.7], "#cbd5df", 0.25);
}

type DeskProps = { readonly lid: THREE.MeshLambertMaterial; readonly book: THREE.Object3D };

function addDesk({ scene, kit }: OfficeBuild, { x, z }: FloorPoint, name: string): DeskProps {
  const desk = addGroup(scene, [x, 0, z]);
  const color = colorFor(name);
  const lid = kit.privateMaterial("#cdd6df");
  kit.box(desk, [1.9, 0.08, 0.95], [0, 0.78, 0], "#ffffff", 0.04);
  for (const side of SIDES)
    kit.box(desk, [0.09, 0.76, 0.8], [side * 0.84, 0.38, 0], "#f1e6d3", 0.04);
  kit.box(desk, [1.6, 0.46, 0.07], [0, 0.5, 0.36], "#f1e6d3", 0.03);
  kit.box(desk, [1.6, 0.09, 0.08], [0, 0.62, 0.365], color, 0.03);
  kit.box(desk, [0.52, 0.03, 0.34], [0, 0.835, -0.2], "#b9c4cf", 0.015);
  const screen = kit.box(desk, [0.52, 0.34, 0.03], [0, 0.99, 0.01], lid, 0.015);
  screen.rotation.x = 0.28;
  kit.ball(screen, 0.035, [0, 0, 0.012], "#ffffff", [1, 1, 0.3]);
  const book = addGroup(desk, [-0.62, 0.82, -0.05], 0.2);
  kit.box(book, [0.32, 0.07, 0.42], [0, 0.035, 0], color, 0.02);
  kit.box(book, [0.29, 0.045, 0.43], [0.01, 0.035, 0], "#fffaf0", 0.01);
  kit.rod(desk, 0.07, 0.13, [0.62, 0.885, 0.12], "#ffffff");
  kit.ring(desk, 0.04, 0.014, [0.7, 0.885, 0.12], "#ffffff");
  addChair(kit, desk, { x: 0, z: -0.78, yaw: 0, color });
  return { lid, book };
}

export function addDesks(build: OfficeBuild): Desks {
  const desks: Record<string, DeskSpot> = {};
  const props: Record<string, DeskProps> = {};
  const makeDesk = (position: FloorPoint, name: string): DeskSpot => {
    props[name] = addDesk(build, position, name);
    const { x, z } = position;
    const seatZ = z - SEAT_BEHIND_DESK_Z;
    return {
      x,
      z: seatZ,
      yaw: 0,
      exit: { x: x + DESK_EXIT_X, z: seatZ },
      deskCenter: { x, z },
    };
  };
  for (const [role, position] of Object.entries(DESK_POSITIONS))
    desks[role] = makeDesk(position, role);
  let guestCount = 0;
  const deskFor = (name: string): DeskSpot => {
    if (!desks[name]) {
      const position = GUEST_DESK_POSITIONS[guestCount++ % GUEST_DESK_POSITIONS.length];
      desks[name] = makeDesk(position, name);
    }
    return desks[name];
  };
  const setDeskActivity = (role: string, { isLaptopOpen, isBookOpen }: DeskActivity): void => {
    const desk = props[role];
    if (!desk) return;
    desk.lid.emissive.set(isLaptopOpen ? "#35b6ff" : "#000000");
    desk.book.visible = !isBookOpen;
  };
  return { desks, deskFor, setDeskActivity };
}
