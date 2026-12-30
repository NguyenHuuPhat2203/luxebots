import * as THREE from "three";
import type { Kit } from "./kit.ts";

export function noise(seed: number): number {
  const wave = Math.sin(seed * 127.1) * 43758.5453;
  return wave - Math.floor(wave);
}

export const GROUND_Y = -120;
export const BRIDGE_Z = -250;
export const BRIDGE_DECK_Y = -112;
export const ROOF = { minX: -12.75, maxX: 19.25, minZ: -10.5, maxZ: 9.5 };
export const ROOF_CENTER_X: number = (ROOF.minX + ROOF.maxX) / 2;
export const ROOF_CENTER_Z: number = (ROOF.minZ + ROOF.maxZ) / 2;
export const ROOF_WIDTH: number = ROOF.maxX - ROOF.minX;
export const ROOF_DEPTH: number = ROOF.maxZ - ROOF.minZ;

export type Disposable = { dispose(): void };

export type CityBuild = {
  readonly scene: THREE.Scene;
  readonly kit: Kit;
  readonly own: <Resource extends Disposable>(resource: Resource) => Resource;
};

export function addOwnedMesh<Material extends THREE.Material>(
  { scene, own }: CityBuild,
  geometry: THREE.BufferGeometry,
  material: Material,
): THREE.Mesh<THREE.BufferGeometry, Material> {
  const mesh = new THREE.Mesh(own(geometry), own(material));
  scene.add(mesh);
  return mesh;
}

export function withoutShadows<Shape extends THREE.Mesh>(mesh: Shape): Shape {
  mesh.castShadow = mesh.receiveShadow = false;
  return mesh;
}

export function repeatingTexture(
  { own }: CityBuild,
  canvas: HTMLCanvasElement,
): THREE.CanvasTexture {
  const texture = own(new THREE.CanvasTexture(canvas));
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

export function positionsGeometry({ own }: CityBuild, positions: number[]): THREE.BufferGeometry {
  const geometry = own(new THREE.BufferGeometry());
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  return geometry;
}
