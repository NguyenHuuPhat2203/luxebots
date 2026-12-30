import * as THREE from "three";
import { context2d, createCanvas, INK } from "./canvas.ts";
import { noise } from "./city_build.ts";
import { ROLE_COLOR } from "./colors.ts";
import { DOOR_Z, ROOM, SHELF_X, WALL_HEIGHT } from "./floor_plan.ts";
import { addGroup, type OfficeBuild, WOOD } from "./furniture.ts";

const COVERS = Object.values(ROLE_COLOR);
const CREAM = "#fff6e8";
const MINT = "#c5eedf";
const PLANK_CANVAS_PX = 256;
const PLANK_ROWS = 4;
const BOOK_ROWS = 4;
const SHELF_BOARDS = 5;
const SHELF_ROW_HEIGHT = 0.55;
const SIDES = [-1, 1];

function plankCanvas(): HTMLCanvasElement {
  const planks = createCanvas(PLANK_CANVAS_PX, PLANK_CANVAS_PX);
  const context = context2d(planks);
  context.fillStyle = "#f8e7c4";
  context.fillRect(0, 0, PLANK_CANVAS_PX, PLANK_CANVAS_PX);
  context.strokeStyle = "#eed9ad";
  context.lineWidth = 3;
  const rowHeight = PLANK_CANVAS_PX / PLANK_ROWS;
  for (let i = 0; i < PLANK_ROWS; i++) {
    const y = i * rowHeight;
    const x = i % 2 ? 64 : 192;
    context.beginPath();
    context.moveTo(0, y + 1.5);
    context.lineTo(PLANK_CANVAS_PX, y + 1.5);
    context.moveTo(x, y);
    context.lineTo(x, y + rowHeight);
    context.stroke();
  }
  return planks;
}

export function addFloor({ scene, kit, owned }: OfficeBuild): void {
  kit.box(scene, [19.2, 0.4, 14.4], [0, -0.2, -0.4], "#dcc294", 0.16);
  const wood = new THREE.CanvasTexture(plankCanvas());
  wood.wrapS = wood.wrapT = THREE.RepeatWrapping;
  wood.repeat.set(4.5, 5);
  wood.colorSpace = THREE.SRGBColorSpace;
  wood.anisotropy = 8;
  const geometry = new THREE.PlaneGeometry(ROOM.maxX - ROOM.minX, ROOM.maxZ - ROOM.minZ);
  const material = new THREE.MeshLambertMaterial({ map: wood });
  owned.push(geometry, material);
  const floor = new THREE.Mesh(geometry, material);
  scene.add(floor);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, 0.004, (ROOM.minZ + ROOM.maxZ) / 2);
  floor.receiveShadow = true;
  owned.push(wood);
}

function addSideWall(
  { scene, kit }: OfficeBuild,
  side: number,
  { fromZ, toZ }: { fromZ: number; toZ: number },
): void {
  const length = toZ - fromZ;
  const middle = (fromZ + toZ) / 2;
  kit.box(scene, [0.3, WALL_HEIGHT, length], [side * 9.15, WALL_HEIGHT / 2, middle], CREAM, 0.1);
  kit.box(scene, [0.08, 0.9, length - 0.1], [side * 8.97, 0.45, middle], MINT, 0.03);
}

export function addWalls(build: OfficeBuild): void {
  const { scene, kit } = build;
  kit.box(scene, [18.6, WALL_HEIGHT, 0.3], [0, WALL_HEIGHT / 2, ROOM.minZ - 0.15], CREAM, 0.1);
  kit.box(scene, [18, 0.9, 0.08], [0, 0.45, ROOM.minZ + 0.03], MINT, 0.03);
  addSideWall(build, -1, { fromZ: ROOM.minZ - 0.3, toZ: ROOM.maxZ });
  addSideWall(build, 1, { fromZ: ROOM.minZ - 0.3, toZ: DOOR_Z - 0.85 });
  addSideWall(build, 1, { fromZ: DOOR_Z + 0.85, toZ: ROOM.maxZ });
  kit.box(scene, [0.3, 0.5, 1.9], [9.15, WALL_HEIGHT - 0.25, DOOR_Z], CREAM, 0.1);
  kit.box(scene, [1.5, 2.05, 0.09], [10.05, 1.03, DOOR_Z - 0.82], "#ffc27a", 0.04);
  kit.ball(scene, 0.07, [10.6, 1, DOOR_Z - 0.74], "#fff6e8");
  kit.box(scene, [1, 0.05, 1.3], [8.2, 0.02, DOOR_Z], "#ffb86b", 0.02);
}

function addWindowsAndBoard({ scene, kit }: OfficeBuild): void {
  const wallZ = ROOM.minZ;
  for (const x of [0.9, 4.1, 7.2]) {
    kit.box(scene, [2.3, 1.3, 0.12], [x, 1.75, wallZ + 0.03], "#ffffff", 0.05);
    kit.box(scene, [2.06, 1.06, 0.14], [x, 1.75, wallZ + 0.04], kit.lit("#a9ddff"), 0.03);
    kit.box(scene, [0.07, 1.06, 0.18], [x, 1.75, wallZ + 0.04], "#ffffff", 0.02);
    kit.box(scene, [2.5, 0.08, 0.26], [x, 1.07, wallZ + 0.1], "#ffffff", 0.03);
  }
  kit.box(scene, [2.5, 1.3, 0.08], [-3.3, 1.8, wallZ + 0.03], "#d5dee6", 0.04);
  kit.box(scene, [2.36, 1.16, 0.1], [-3.3, 1.8, wallZ + 0.03], "#ffffff", 0.03);
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3 - (i % 2); j++)
      kit.box(
        scene,
        [0.5, 0.26, 0.03],
        [-4.08 + i * 0.78 + (j % 2) * 0.08, 2.14 - j * 0.34, wallZ + 0.09],
        COVERS[(i * 3 + j * 2) % COVERS.length],
        0.02,
      );
}

function addClock({ scene, kit }: OfficeBuild): void {
  const wallZ = ROOM.minZ;
  const clock = addGroup(scene, [-1.25, 2.05, wallZ + 0.04]);
  clock.rotation.x = Math.PI / 2;
  kit.rod(clock, 0.3, 0.06, [0, 0, 0], INK);
  kit.rod(clock, 0.25, 0.08, [0, 0, 0], "#ffffff");
  kit.box(scene, [0.04, 0.2, 0.02], [-1.25, 2.13, wallZ + 0.09], INK, 0.01);
  kit.box(scene, [0.14, 0.04, 0.02], [-1.19, 2.05, wallZ + 0.09], INK, 0.01);
}

export function addBackWall(build: OfficeBuild): void {
  addWindowsAndBoard(build);
  addClock(build);
}

function addBooks({ scene, kit }: OfficeBuild, shelfZ: number): void {
  let seed = 0;
  for (let i = 0; i < BOOK_ROWS; i++)
    for (let x = SHELF_X - 1.4; x < SHELF_X + 1.28; seed++) {
      const width = 0.1 + Math.floor(noise(seed) * 3) * 0.03;
      const height = 0.3 + Math.floor(noise(seed + 50) * 3) * 0.06;
      if (noise(seed + 9) > 0.12)
        kit.box(
          scene,
          [width, height, 0.34],
          [x + width / 2, 0.1 + i * SHELF_ROW_HEIGHT + height / 2, shelfZ + 0.03],
          COVERS[Math.floor(noise(seed + 3) * COVERS.length)],
          0.02,
        );
      x += width + 0.015;
    }
}

export function addBookcase(build: OfficeBuild): void {
  const { scene, kit } = build;
  const shelfZ = ROOM.minZ + 0.26;
  kit.box(scene, [3.1, 2.3, 0.06], [SHELF_X, 1.15, ROOM.minZ + 0.04], "#cf955c", 0.02);
  for (const side of SIDES)
    kit.box(scene, [0.1, 2.3, 0.5], [SHELF_X + side * 1.5, 1.15, shelfZ], WOOD, 0.04);
  for (let i = 0; i < SHELF_BOARDS; i++)
    kit.box(scene, [3, 0.08, 0.5], [SHELF_X, 0.06 + i * SHELF_ROW_HEIGHT, shelfZ], WOOD, 0.03);
  addBooks(build, shelfZ);
}
