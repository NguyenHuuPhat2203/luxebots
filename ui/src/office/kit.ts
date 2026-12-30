import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

export type Vec3Tuple = [number, number, number];
export type Surface = string | THREE.Material;

const SMALL_CORNER_RADIUS = 0.1;
const SMALL_BALL_RADIUS = 0.15;

export class Kit {
  private readonly materials = new Map<string, THREE.Material>();
  private readonly geometries = new Map<string, THREE.BufferGeometry>();

  material(color: string): THREE.Material {
    let material = this.materials.get(color);
    if (!material) {
      material = new THREE.MeshLambertMaterial({ color });
      this.materials.set(color, material);
    }
    return material;
  }

  lit(color: string): THREE.Material {
    let material = this.materials.get(`lit${color}`);
    if (!material) {
      material = new THREE.MeshBasicMaterial({ color });
      this.materials.set(`lit${color}`, material);
    }
    return material;
  }

  privateMaterial(color: string): THREE.MeshLambertMaterial {
    const material = new THREE.MeshLambertMaterial({ color });
    this.materials.set(`own${this.materials.size}`, material);
    return material;
  }

  private addMesh(
    parent: THREE.Object3D,
    shape: { key: string; make: () => THREE.BufferGeometry },
    position: Vec3Tuple,
    surface: Surface,
  ): THREE.Mesh {
    let geometry = this.geometries.get(shape.key);
    if (!geometry) {
      geometry = shape.make();
      this.geometries.set(shape.key, geometry);
    }
    const material = typeof surface === "string" ? this.material(surface) : surface;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(...position);
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }

  box(
    parent: THREE.Object3D,
    [width, height, depth]: Vec3Tuple,
    position: Vec3Tuple,
    surface: Surface,
    radius: number = 0.06,
  ): THREE.Mesh {
    const segments = radius < SMALL_CORNER_RADIUS ? 2 : 4;
    const shape = {
      key: `b${width},${height},${depth},${radius}`,
      make: (): THREE.BufferGeometry =>
        new RoundedBoxGeometry(width, height, depth, segments, radius),
    };
    return this.addMesh(parent, shape, position, surface);
  }

  ball(
    parent: THREE.Object3D,
    radius: number,
    position: Vec3Tuple,
    surface: Surface,
    stretch: Vec3Tuple = [1, 1, 1],
  ): THREE.Mesh {
    const segments = radius < SMALL_BALL_RADIUS ? 10 : 24;
    const shape = {
      key: `s${segments}`,
      make: (): THREE.BufferGeometry => new THREE.SphereGeometry(1, segments, segments * 0.7),
    };
    const mesh = this.addMesh(parent, shape, position, surface);
    mesh.scale.set(radius * stretch[0], radius * stretch[1], radius * stretch[2]);
    return mesh;
  }

  cap(
    parent: THREE.Object3D,
    radius: number,
    angle: number,
    position: Vec3Tuple,
    surface: Surface,
  ): THREE.Mesh {
    const shape = {
      key: `h${angle}`,
      make: (): THREE.BufferGeometry =>
        new THREE.SphereGeometry(1, 24, 12, 0, Math.PI * 2, 0, angle),
    };
    const mesh = this.addMesh(parent, shape, position, surface);
    mesh.scale.setScalar(radius);
    return mesh;
  }

  rod(
    parent: THREE.Object3D,
    radius: number,
    height: number,
    position: Vec3Tuple,
    surface: Surface,
    topRadius: number = radius,
  ): THREE.Mesh {
    const shape = {
      key: `c${radius},${topRadius},${height}`,
      make: (): THREE.BufferGeometry => new THREE.CylinderGeometry(topRadius, radius, height, 24),
    };
    return this.addMesh(parent, shape, position, surface);
  }

  pill(
    parent: THREE.Object3D,
    radius: number,
    height: number,
    position: Vec3Tuple,
    surface: Surface,
  ): THREE.Mesh {
    const shape = {
      key: `p${radius},${height}`,
      make: (): THREE.BufferGeometry =>
        new THREE.CapsuleGeometry(radius, height - 2 * radius, 6, 16),
    };
    return this.addMesh(parent, shape, position, surface);
  }

  ring(
    parent: THREE.Object3D,
    radius: number,
    tube: number,
    position: Vec3Tuple,
    surface: Surface,
    arc: number = Math.PI * 2,
  ): THREE.Mesh {
    const shape = {
      key: `t${radius},${tube},${arc}`,
      make: (): THREE.BufferGeometry => new THREE.TorusGeometry(radius, tube, 8, 24, arc),
    };
    return this.addMesh(parent, shape, position, surface);
  }

  dispose(): void {
    for (const geometry of this.geometries.values()) geometry.dispose();
    for (const material of this.materials.values()) material.dispose();
  }
}
