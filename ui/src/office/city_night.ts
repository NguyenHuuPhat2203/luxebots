import * as THREE from "three";
import { wrap, type Animation } from "./city_bridge.ts";
import {
  type CityBuild,
  GROUND_Y,
  noise,
  positionsGeometry,
  withoutShadows,
} from "./city_build.ts";
import type { Painter } from "./city_skyline.ts";

const STAR_COUNT = 260;
const STAR_DOME_RADIUS = 340;
const STREET_CAR_COUNT = 28;
const STREET_SPACING = 24;
const LAMP_SPACING = 6;
const STREET_MIN_X = -180;
const STREET_MAX_X = 180;
const STREET_MIN_Z = -100;
const STREET_MAX_Z = 104;
const CAR_LENGTH = 2.5;
const CLOUD_DRIFT = 30;

function addStars({ own }: CityBuild, night: THREE.Group): void {
  const positions = new Float32Array(STAR_COUNT * 3);
  for (let i = 0; i < STAR_COUNT; i++) {
    const azimuth = noise(i) * Math.PI * 2;
    const height = 0.05 + noise(i + 300) * 0.95;
    const flatRadius = Math.sqrt(1 - height * height) * STAR_DOME_RADIUS;
    positions.set(
      [Math.cos(azimuth) * flatRadius, height * STAR_DOME_RADIUS, Math.sin(azimuth) * flatRadius],
      i * 3,
    );
  }
  const geometry = own(new THREE.BufferGeometry());
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const material = own(
    new THREE.PointsMaterial({
      color: "#fff3d6",
      size: 2,
      sizeAttenuation: false,
      fog: false,
      depthWrite: false,
    }),
  );
  night.add(new THREE.Points(geometry, material));
}

function addMoonDisc(
  { own }: CityBuild,
  moon: THREE.Group,
  { radius, color, opacity, z }: { radius: number; color: string; opacity: number; z: number },
): void {
  const material = new THREE.MeshBasicMaterial({
    color,
    fog: false,
    transparent: opacity < 1,
    opacity,
    depthWrite: false,
  });
  const disc = new THREE.Mesh(own(new THREE.CircleGeometry(radius, 32)), own(material));
  disc.position.z = z;
  moon.add(disc);
}

export function addNightSky(build: CityBuild): THREE.Group {
  const night = new THREE.Group();
  addStars(build, night);
  const moon = new THREE.Group();
  moon.position.set(-136, 170, -262);
  moon.lookAt(0, 0, 0);
  addMoonDisc(build, moon, { radius: 44, color: "#bcd0f0", opacity: 0.12, z: -1 });
  addMoonDisc(build, moon, { radius: 22, color: "#f3efdc", opacity: 1, z: 0 });
  night.add(moon);
  build.scene.add(night);
  return night;
}

export function addClouds({ scene, kit, own }: CityBuild): Painter & Animation {
  const cloudMaterial = own(new THREE.MeshBasicMaterial({ color: "#ffffff" }));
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
  ].map(([x, y, z, scale]) => {
    const group = new THREE.Group();
    group.position.set(x, y, z);
    group.scale.setScalar(scale * 3);
    scene.add(group);
    for (const [puffX, puffY, radius] of [
      [0, 0, 1],
      [-1.1, -0.15, 0.7],
      [1.2, -0.1, 0.8],
      [0.2, 0.5, 0.75],
    ])
      withoutShadows(kit.ball(group, radius, [puffX, puffY, 0], cloudMaterial, [1, 0.8, 1]));
    return { group, homeX: x };
  });
  return {
    setDusk: (isDusk: boolean): void => {
      for (const cloud of clouds) cloud.group.visible = !isDusk;
    },
    advance: (seconds: number): void => {
      for (let i = 0; i < clouds.length; i++)
        clouds[i].group.position.x =
          clouds[i].homeX + CLOUD_DRIFT * Math.sin(seconds * (0.02 + i * 0.002));
    },
  };
}

function evenlySpaced(first: number, count: number): number[] {
  return Array.from({ length: count }, (_, i) => first + STREET_SPACING * i);
}

const STREET_XS = evenlySpaced(STREET_MIN_X, 16);
const STREET_ZS = evenlySpaced(STREET_MIN_Z, 9);

function addStreetLamps(build: CityBuild): THREE.Points {
  const positions: number[] = [];
  const height = GROUND_Y + 1.2;
  for (const z of STREET_ZS)
    for (let x = STREET_MIN_X; x <= STREET_MAX_X; x += LAMP_SPACING) positions.push(x, height, z);
  for (const x of STREET_XS)
    for (let z = STREET_MIN_Z; z <= STREET_MAX_Z; z += LAMP_SPACING) positions.push(x, height, z);
  const material = build.own(
    new THREE.PointsMaterial({ color: "#ffb15e", size: 2.8, sizeAttenuation: false }),
  );
  const lamps = new THREE.Points(positionsGeometry(build, positions), material);
  build.scene.add(lamps);
  return lamps;
}

type CarRoute = {
  readonly isAlongZ: boolean;
  readonly direction: number;
  readonly laneOffset: number;
  readonly speed: number;
  readonly phase: number;
};

function carRoute(index: number): CarRoute {
  const direction = index % 4 < 2 ? 1 : -1;
  const isAlongZ = index % 2 === 1;
  const street = isAlongZ
    ? STREET_XS[(index * 5) % STREET_XS.length]
    : STREET_ZS[(index * 3) % STREET_ZS.length];
  return {
    isAlongZ,
    direction,
    laneOffset: street + direction * 1.6,
    speed: 6 + (index % 5) * 2,
    phase: noise(index + 60) * 360,
  };
}

function placeCar(
  positions: Float32Array,
  offset: number,
  { route, seconds }: { route: CarRoute; seconds: number },
): void {
  const { isAlongZ, direction, laneOffset, speed, phase } = route;
  const travelled = phase + direction * seconds * speed;
  const along = isAlongZ
    ? STREET_MIN_Z + wrap(travelled, STREET_MAX_Z - STREET_MIN_Z)
    : STREET_MIN_X + wrap(travelled, STREET_MAX_X - STREET_MIN_X);
  const tail = along - direction * CAR_LENGTH;
  positions[offset] = isAlongZ ? laneOffset : along;
  positions[offset + 1] = positions[offset + 4] = GROUND_Y + 0.6;
  positions[offset + 2] = isAlongZ ? along : laneOffset;
  positions[offset + 3] = isAlongZ ? laneOffset : tail;
  positions[offset + 5] = isAlongZ ? tail : laneOffset;
}

function addStreetTraffic({ scene, own }: CityBuild): { points: THREE.Points } & Animation {
  const positions = new Float32Array(STREET_CAR_COUNT * 6);
  const colors = new Float32Array(STREET_CAR_COUNT * 6);
  const routes = Array.from({ length: STREET_CAR_COUNT }, (_, i) => {
    colors.set([1, 0.95, 0.75, 1, 0.25, 0.2], i * 6);
    return carRoute(i);
  });
  const geometry = own(new THREE.BufferGeometry());
  const positionAttribute = new THREE.BufferAttribute(positions, 3);
  geometry.setAttribute("position", positionAttribute);
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const material = own(
    new THREE.PointsMaterial({ size: 3, sizeAttenuation: false, vertexColors: true }),
  );
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  scene.add(points);
  const advance = (seconds: number): void => {
    if (!points.visible) return;
    for (let i = 0; i < STREET_CAR_COUNT; i++)
      placeCar(positions, i * 6, { route: routes[i], seconds });
    positionAttribute.needsUpdate = true;
  };
  return { points, advance };
}

export function addStreetLights(build: CityBuild): Painter & Animation {
  const lamps = addStreetLamps(build);
  const traffic = addStreetTraffic(build);
  return {
    setDusk: (isDusk: boolean): void => {
      lamps.visible = traffic.points.visible = isDusk;
    },
    advance: traffic.advance,
  };
}
