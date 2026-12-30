import * as THREE from "three";
import { buildCity, type City } from "./city.ts";
import {
  BACK_LANE_Z,
  DOOR_Z,
  EXIT_LANE_X,
  MEETING_TABLE,
  SHELF_X,
  type Spot,
} from "./floor_plan.ts";
import {
  addCorners,
  addDesks,
  addLounge,
  addMeetingTable,
  type Desks,
  type OfficeBuild,
} from "./furniture.ts";
import { Kit } from "./kit.ts";
import { addBackWall, addBookcase, addFloor, addWalls } from "./room.ts";

export type World = Desks & {
  readonly scene: THREE.Scene;
  readonly kit: Kit;
  readonly shelf: Spot;
  readonly door: Spot;
  readonly meetingPlaces: Spot[];
  readonly quotaLamp: THREE.PointLight;
  readonly setDusk: (isDusk: boolean) => void;
  readonly drift: (seconds: number) => void;
  readonly dispose: () => void;
};

const DAY = {
  sky: "#ffffff",
  ground: "#f6e9d4",
  hemisphereIntensity: 1.9,
  sun: "#fff1dc",
  sunIntensity: 2,
  indoorIntensity: 0,
};
const DUSK = {
  sky: "#a3b6dd",
  ground: "#a08a78",
  hemisphereIntensity: 1.25,
  sun: "#c6d8ff",
  sunIntensity: 0.7,
  indoorIntensity: 75,
};
const SHADOW_MAP_PX = 2048;
const MEETING_PLACE_OFFSETS_X = [0, 1, -1, 2, -2];
const BEHIND_TABLE_Z = 1.4;

function createSun(): THREE.DirectionalLight {
  const sun = new THREE.DirectionalLight();
  sun.position.set(9, 17, 11);
  sun.castShadow = true;
  sun.shadow.mapSize.set(SHADOW_MAP_PX, SHADOW_MAP_PX);
  sun.shadow.radius = 4;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;
  Object.assign(sun.shadow.camera, { left: -19, right: 19, top: 19, bottom: -19, far: 70 });
  return sun;
}

function addLights({ scene, owned }: OfficeBuild): {
  quotaLamp: THREE.PointLight;
  paintLights: (isDusk: boolean) => void;
} {
  const hemisphere = new THREE.HemisphereLight();
  const sun = createSun();
  const indoor = new THREE.PointLight("#ffd9a0", 0, 40);
  indoor.position.set(0, 4.5, -0.5);
  const quotaLamp = new THREE.PointLight("#ff3b3b", 0, 30);
  quotaLamp.position.set(0, 3, 0);
  scene.add(hemisphere, sun, indoor, quotaLamp);
  owned.push({ dispose: () => sun.shadow.map?.dispose() });
  const paintLights = (isDusk: boolean): void => {
    const palette = isDusk ? DUSK : DAY;
    hemisphere.color.set(palette.sky);
    hemisphere.groundColor.set(palette.ground);
    hemisphere.intensity = palette.hemisphereIntensity;
    sun.color.set(palette.sun);
    sun.intensity = palette.sunIntensity;
    indoor.intensity = palette.indoorIntensity;
  };
  return { quotaLamp, paintLights };
}

function furnish(build: OfficeBuild): Desks {
  addFloor(build);
  addWalls(build);
  addBackWall(build);
  addBookcase(build);
  addLounge(build);
  addMeetingTable(build);
  addCorners(build);
  return addDesks(build);
}

function meetingPlaces(): Spot[] {
  const z = MEETING_TABLE.z - BEHIND_TABLE_Z;
  return MEETING_PLACE_OFFSETS_X.map((offset) => ({
    x: MEETING_TABLE.x + offset,
    z,
    yaw: 0,
    exit: { x: EXIT_LANE_X, z },
  }));
}

export function buildWorld(): World {
  const scene = new THREE.Scene();
  const kit = new Kit();
  const owned: { dispose(): void }[] = [kit];
  const build: OfficeBuild = { scene, kit, owned };
  const { quotaLamp, paintLights } = addLights(build);
  const city: City = buildCity({ scene, kit, owned, doorZ: DOOR_Z });
  const setDusk = (isDusk: boolean): void => {
    city.setDusk(isDusk);
    paintLights(isDusk);
  };
  setDusk(false);
  return {
    scene,
    kit,
    ...furnish(build),
    quotaLamp,
    setDusk,
    drift: city.drift,
    shelf: { x: SHELF_X, z: BACK_LANE_Z, yaw: Math.PI },
    door: { x: 14, z: DOOR_Z, yaw: -Math.PI / 2, exit: { x: EXIT_LANE_X, z: DOOR_Z } },
    meetingPlaces: meetingPlaces(),
    dispose: () => {
      for (const resource of owned) resource.dispose();
    },
  };
}
