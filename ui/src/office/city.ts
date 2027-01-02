import * as THREE from "three";
import { addBridge, addBridgeCars, addReflections } from "./city_bridge.ts";
import { type CityBuild, type Disposable, withoutShadows } from "./city_build.ts";
import { addClouds, addNightSky, addStreetLights } from "./city_night.ts";
import { addLiftWalk, addRoofDeck, addRoofFurniture, addStringLights } from "./city_roof.ts";
import { addGroundPlanes, addHouses, addSkyDome, type Rooftop } from "./city_skyline.ts";
import type { Kit } from "./kit.ts";

export type City = {
  readonly setDusk: (isDusk: boolean) => void;
  readonly drift: (seconds: number) => void;
};

export type CityOptions = {
  readonly scene: THREE.Scene;
  readonly kit: Kit;
  readonly owned: Disposable[];
  readonly doorZ: number;
};

const BEACON_RED = "#ff3b3b";
const BEACON_DIM = "#5a2020";
const BEACON_PERIOD_SECONDS = 1.7;
const BEACON_ON_SECONDS = 0.6;
const ROOFTOP_BEACON_COUNT = 6;

function addBeacons(build: CityBuild, rooftops: Rooftop[]): THREE.MeshBasicMaterial[] {
  const beacons = [0, 1].map(() => build.own(new THREE.MeshBasicMaterial({ color: BEACON_RED })));
  const tallest = [...rooftops].sort((a, b) => b.top - a.top).slice(0, ROOFTOP_BEACON_COUNT);
  tallest.forEach(({ x, z, top }, i) => {
    withoutShadows(build.kit.ball(build.scene, 0.9, [x, top + 0.9, z], beacons[i % 2]));
  });
  return beacons;
}

function blinkBeacons(beacons: THREE.MeshBasicMaterial[]): (seconds: number) => void {
  const litColor = new THREE.Color(BEACON_RED);
  const dimColor = new THREE.Color(BEACON_DIM);
  return (seconds: number): void => {
    for (let i = 0; i < beacons.length; i++) {
      const shifted = seconds + (i * BEACON_PERIOD_SECONDS) / beacons.length;
      const isLit = shifted % BEACON_PERIOD_SECONDS < BEACON_ON_SECONDS;
      beacons[i].color.copy(isLit ? litColor : dimColor);
    }
  };
}

export function buildCity({ scene, kit, owned, doorZ }: CityOptions): City {
  const own = <Resource extends Disposable>(resource: Resource): Resource => {
    owned.push(resource);
    return resource;
  };
  const build: CityBuild = { scene, kit, own };
  const sky = addSkyDome(build);
  const ground = addGroundPlanes(build);
  const houses = addHouses(build);
  const beacons = addBeacons(build, houses.rooftops);
  addRoofDeck(build);
  addLiftWalk(build, doorZ);
  addRoofFurniture(build, beacons);
  const stringLights = addStringLights(build);
  const bridgeLights = addBridge(build, beacons);
  const bridgeCars = addBridgeCars(build);
  const nightSky = addNightSky(build);
  const clouds = addClouds(build);
  const streetLights = addStreetLights(build);
  const reflections = addReflections(build);
  const blink = blinkBeacons(beacons);
  const setDusk = (isDusk: boolean): void => {
    for (const painter of [sky, ground, houses, stringLights, clouds, streetLights])
      painter.setDusk(isDusk);
    nightSky.visible = bridgeLights.visible = isDusk;
    for (const reflection of reflections) reflection.visible = isDusk;
  };
  const drift = (seconds: number): void => {
    for (const animation of [clouds, bridgeCars, streetLights]) animation.advance(seconds);
    blink(seconds);
  };
  drift(0);
  return { setDusk, drift };
}
