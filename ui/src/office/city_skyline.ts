import * as THREE from "three";
import { context2d, createCanvas } from "./canvas.ts";
import {
  addOwnedMesh,
  BRIDGE_DECK_Y,
  BRIDGE_Z,
  type CityBuild,
  GROUND_Y,
  noise,
  ROOF_CENTER_X,
  ROOF_CENTER_Z,
  ROOF_DEPTH,
  ROOF_WIDTH,
  repeatingTexture,
  withoutShadows,
} from "./city_build.ts";

const SKY = {
  day: { top: "#58b9ff", mid: "#9fd6ff", low: "#dff3ff", fog: "#dff3ff" },
  dusk: { top: "#0a1226", mid: "#1b3158", low: "#d79a6a", fog: "#4a6f7e" },
};
const PASTEL = ["#f6ecd2", "#f9d1b0", "#e9d3a8", "#c5eedf", "#bfe0f5", "#a9b8c6", "#e0a58a"];
const WINDOW_WIDTH_M = 2.4;
const WINDOW_HEIGHT_M = 3.2;
const WINDOWS_PER_SIDE = 4;
const WINDOW_CANVAS_PX = 128;
const WINDOW_CELL_PX: number = WINDOW_CANVAS_PX / WINDOWS_PER_SIDE;
const WINDOW_SIZE_PX = { tall: { width: 18, height: 22 }, wide: { width: 27, height: 13 } };
const LIT_COLORS = ["#ffd27a", "#ffe3a0", "#ffc866", "#9fd4ee", "#ffb868"];
const NEAR_HOUSE_COLUMNS = 17;
const NEAR_HOUSE_ROWS = 10;
const HOUSE_SPACING = 24;
const STREET_GAP = 12;
const FAR_SHORE_HOUSES = 72;
const ROOFTOP_ITEM_MAX_SEED = 900;
const TOWER_SEED = 999;
const FAR_SHORE_SEED = 2000;

type WindowKind = "tall" | "wide";

function paintWindow(
  context: CanvasRenderingContext2D,
  { kind, row, column, isLit }: { kind: WindowKind; row: number; column: number; isLit: boolean },
): void {
  const seed = (kind === "tall" ? 0 : 50) + row * WINDOWS_PER_SIDE + column;
  if (isLit) {
    const isFloorDark = noise(row + (kind === "tall" ? 300 : 350)) > 0.22;
    if (isFloorDark && noise(seed + 7) > 0.4) return;
    context.fillStyle = LIT_COLORS[Math.floor(noise(seed + 70) * LIT_COLORS.length)];
  } else context.fillStyle = "#8cc4ea";
  const { width, height } = WINDOW_SIZE_PX[kind];
  context.fillRect(
    column * WINDOW_CELL_PX + (WINDOW_CELL_PX - width) / 2,
    row * WINDOW_CELL_PX + (WINDOW_CELL_PX - height) / 2,
    width,
    height,
  );
}

function windowCanvas(kind: WindowKind, { isLit }: { isLit: boolean }): HTMLCanvasElement {
  const canvas = createCanvas(WINDOW_CANVAS_PX, WINDOW_CANVAS_PX);
  const context = context2d(canvas);
  context.fillStyle = isLit ? "#000000" : "#ffffff";
  context.fillRect(0, 0, WINDOW_CANVAS_PX, WINDOW_CANVAS_PX);
  for (let row = 0; row < WINDOWS_PER_SIDE; row++)
    for (let column = 0; column < WINDOWS_PER_SIDE; column++)
      paintWindow(context, { kind, row, column, isLit });
  return canvas;
}

export type Painter = { readonly setDusk: (isDusk: boolean) => void };

export function addSkyDome(build: CityBuild): Painter {
  const fog = new THREE.Fog(0, 150, 560);
  build.scene.fog = fog;
  const skyCanvas = createCanvas(4, 256);
  const skyMap = new THREE.CanvasTexture(skyCanvas);
  skyMap.colorSpace = THREE.SRGBColorSpace;
  build.own(skyMap);
  const dome = addOwnedMesh(
    build,
    new THREE.SphereGeometry(400, 24, 16),
    new THREE.MeshBasicMaterial({
      map: skyMap,
      side: THREE.BackSide,
      fog: false,
      depthWrite: false,
    }),
  );
  dome.renderOrder = -1;
  const setDusk = (isDusk: boolean): void => {
    const palette = isDusk ? SKY.dusk : SKY.day;
    const context = context2d(skyCanvas);
    const fade = context.createLinearGradient(0, 0, 0, 128);
    fade.addColorStop(0, palette.top);
    fade.addColorStop(0.6, palette.mid);
    fade.addColorStop(0.92, palette.low);
    fade.addColorStop(1, palette.fog);
    context.fillStyle = fade;
    context.fillRect(0, 0, 4, 128);
    context.fillStyle = palette.fog;
    context.fillRect(0, 128, 4, 128);
    skyMap.needsUpdate = true;
    fog.color.set(palette.fog);
  };
  return { setDusk };
}

function streetGridCanvas(): HTMLCanvasElement {
  const canvas = createCanvas(128, 128);
  const context = context2d(canvas);
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, 128, 128);
  context.fillStyle = "#6f7880";
  for (const [x, y, width, height] of [
    [0, 0, 128, 12],
    [0, 116, 128, 12],
    [0, 0, 12, 128],
    [116, 0, 12, 128],
  ])
    context.fillRect(x, y, width, height);
  return canvas;
}

function addPlane(
  build: CityBuild,
  { width, depth }: { width: number; depth: number },
  material: THREE.MeshLambertMaterial,
): THREE.Mesh {
  const plane = addOwnedMesh(build, new THREE.PlaneGeometry(width, depth), material);
  plane.rotation.x = -Math.PI / 2;
  return plane;
}

export function addGroundPlanes(build: CityBuild): Painter {
  const grid = repeatingTexture(build, streetGridCanvas());
  grid.repeat.set(38, 24);
  const streetMaterial = new THREE.MeshLambertMaterial({ color: "#b9c3c9", map: grid });
  addPlane(build, { width: 912, depth: 576 }, streetMaterial).position.set(12, GROUND_Y, 164);
  const bayMaterial = new THREE.MeshLambertMaterial({ color: "#6fb4d6" });
  addPlane(build, { width: 1400, depth: 300 }, bayMaterial).position.set(0, GROUND_Y + 0.1, -274);
  const shoreMaterial = new THREE.MeshLambertMaterial({ color: "#9aa7b0" });
  addPlane(build, { width: 1400, depth: 120 }, shoreMaterial).position.set(0, GROUND_Y + 0.2, -400);
  const setDusk = (isDusk: boolean): void => {
    streetMaterial.color.set(isDusk ? "#5b6d88" : "#b9c3c9");
    bayMaterial.color.set(isDusk ? "#12394f" : "#6fb4d6");
    shoreMaterial.color.set(isDusk ? "#2f3a4c" : "#9aa7b0");
  };
  return { setDusk };
}

type House = {
  readonly x: number;
  readonly z: number;
  readonly width: number;
  readonly depth: number;
  readonly height: number;
  readonly seed: number;
};

export type Rooftop = { readonly x: number; readonly z: number; readonly top: number };

function houseGeometry({ width, depth, height, seed }: House): THREE.BoxGeometry {
  const geometry = new THREE.BoxGeometry(width, height, depth);
  const textureCoordinates = geometry.getAttribute("uv");
  const shift = noise(seed + 9);
  for (let i = 0; i < textureCoordinates.count; i++) {
    const face = Math.floor(i / 4);
    const isTopOrBottom = face === 2 || face === 3;
    if (isTopOrBottom) continue;
    const span = face < 2 ? depth : width;
    textureCoordinates.setXY(
      i,
      (textureCoordinates.getX(i) * span) / (WINDOWS_PER_SIDE * WINDOW_WIDTH_M) + shift,
      (textureCoordinates.getY(i) * height) / (WINDOWS_PER_SIDE * WINDOW_HEIGHT_M),
    );
  }
  geometry.clearGroups();
  geometry.addGroup(0, 12, 0);
  geometry.addGroup(12, 6, 1);
  geometry.addGroup(24, 12, 0);
  return geometry;
}

function addRooftopItem({ scene, kit }: CityBuild, house: House): void {
  const { x, z, width, depth, height, seed } = house;
  const top = GROUND_Y + height;
  const itemX = x + (noise(seed + 12) - 0.5) * width * 0.5;
  const itemZ = z + (noise(seed + 13) - 0.5) * depth * 0.5;
  if (noise(seed + 14) < 0.3)
    withoutShadows(kit.rod(scene, 1, 2.4, [itemX, top + 1.2, itemZ], "#d49a72"));
  else withoutShadows(kit.box(scene, [3, 1.4, 2.2], [itemX, top + 0.7, itemZ], "#cfd6db", 0.05));
}

class Houses {
  private readonly maps: Record<WindowKind, { plain: THREE.Texture; lit: THREE.Texture }>;
  private readonly walls = new Map<string, THREE.MeshLambertMaterial>();

  constructor(private readonly build: CityBuild) {
    const mapsOf = (kind: WindowKind): { plain: THREE.Texture; lit: THREE.Texture } => ({
      plain: repeatingTexture(build, windowCanvas(kind, { isLit: false })),
      lit: repeatingTexture(build, windowCanvas(kind, { isLit: true })),
    });
    this.maps = { tall: mapsOf("tall"), wide: mapsOf("wide") };
  }

  private wall(color: string, kind: WindowKind): THREE.MeshLambertMaterial {
    const key = color + kind;
    let material = this.walls.get(key);
    if (!material) {
      material = this.build.own(
        new THREE.MeshLambertMaterial({
          color,
          map: this.maps[kind].plain,
          emissiveMap: this.maps[kind].lit,
          emissive: "#000000",
        }),
      );
      this.walls.set(key, material);
    }
    return material;
  }

  add(house: House): void {
    const { x, z, height, seed } = house;
    const { scene, kit, own } = this.build;
    const geometry = houseGeometry(house);
    const color = PASTEL[Math.floor(noise(seed + 4) * PASTEL.length)];
    const sides = this.wall(color, noise(seed + 5) < 0.5 ? "tall" : "wide");
    const mesh = withoutShadows(new THREE.Mesh(own(geometry), [sides, kit.material("#9aa5ae")]));
    mesh.position.set(x, GROUND_Y + height / 2, z);
    scene.add(mesh);
    if (seed < ROOFTOP_ITEM_MAX_SEED && noise(seed + 11) < 0.75) addRooftopItem(this.build, house);
  }

  setDusk(isDusk: boolean): void {
    for (const material of this.walls.values())
      material.emissive.set(isDusk ? "#ffffff" : "#000000");
  }
}

function nearHouse(column: number, row: number): House | null {
  const seed = column * NEAR_HOUSE_ROWS + row;
  const x = -192 + column * HOUSE_SPACING + (noise(seed) - 0.5) * 6;
  const z = -112 + row * HOUSE_SPACING + (noise(seed + 400) - 0.5) * 6;
  const width = 10 + Math.floor(noise(seed + 1) * 7);
  const depth = 10 + Math.floor(noise(seed + 2) * 7);
  const gap = Math.hypot(
    Math.max(0, Math.abs(x - ROOF_CENTER_X) - width / 2 - ROOF_WIDTH / 2),
    Math.max(0, Math.abs(z - ROOF_CENTER_Z) - depth / 2 - ROOF_DEPTH / 2),
  );
  if (gap < STREET_GAP || noise(seed + 800) < 0.12) return null;
  const height = nearHouseHeight({ x, z, gap, seed });
  return { x, z, width, depth, height, seed };
}

function nearHouseHeight({
  x,
  z,
  gap,
  seed,
}: {
  x: number;
  z: number;
  gap: number;
  seed: number;
}): number {
  const isSideTower = gap > 40 && Math.abs(x - ROOF_CENTER_X) > 45 + 0.35 * (30 - z);
  if (isSideTower) return 8 + noise(seed + 3) ** 1.5 * (25 - GROUND_Y - 8);
  const sightline = Math.min(-14, BRIDGE_DECK_Y + 0.496 * (z - BRIDGE_Z) - 10);
  const top = sightline - noise(seed + 3) ** 2 * 6;
  return Math.max(8, top - GROUND_Y);
}

function addNearHouses(houses: Houses): Rooftop[] {
  const rooftops: Rooftop[] = [];
  for (let column = 0; column < NEAR_HOUSE_COLUMNS; column++)
    for (let row = 0; row < NEAR_HOUSE_ROWS; row++) {
      const house = nearHouse(column, row);
      if (!house) continue;
      houses.add(house);
      rooftops.push({ x: house.x, z: house.z, top: GROUND_Y + house.height });
    }
  return rooftops;
}

function addFarShore(houses: Houses): void {
  for (let i = 0; i < FAR_SHORE_HOUSES; i++)
    houses.add({
      x: -380 + (i >> 1) * 21 + (noise(i + 2000) - 0.5) * 8,
      z: -350 - (i % 2) * 34 + (noise(i + 2100) - 0.5) * 10,
      width: 12 + Math.floor(noise(i + 2200) * 8),
      depth: 12 + Math.floor(noise(i + 2300) * 8),
      height: 14 + noise(i + 2400) ** 2 * 40,
      seed: FAR_SHORE_SEED + i,
    });
}

export function addHouses(build: CityBuild): Painter & { readonly rooftops: Rooftop[] } {
  const houses = new Houses(build);
  houses.add({
    x: ROOF_CENTER_X,
    z: ROOF_CENTER_Z,
    width: ROOF_WIDTH - 0.4,
    depth: ROOF_DEPTH - 0.4,
    height: -GROUND_Y - 0.5,
    seed: TOWER_SEED,
  });
  const rooftops = addNearHouses(houses);
  addFarShore(houses);
  return { rooftops, setDusk: (isDusk: boolean): void => houses.setDusk(isDusk) };
}
