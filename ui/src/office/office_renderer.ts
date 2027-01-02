import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { createCanvas } from "./canvas.ts";

const CAMERA_TARGET = new THREE.Vector3(0.4, 0.4, 0);
const CAMERA_OFFSET = new THREE.Vector3(0, 0.58, 0.82);
const CAMERA_FOV_DEGREES = 30;
const VIEW_WIDTH = 25;
const VIEW_HEIGHT = 15;
const MIN_CAMERA_DISTANCE = 6;
const MAX_CAMERA_DISTANCE = 90;
const MAX_POLAR_ANGLE: number = Math.PI / 2.15;
const MAX_PIXEL_RATIO = 2;
const FALLBACK_SIZE_PX = { width: 800, height: 500 };

export class OfficeRenderer {
  readonly camera: THREE.PerspectiveCamera = new THREE.PerspectiveCamera(
    CAMERA_FOV_DEGREES,
    1,
    0.5,
    600,
  );
  readonly labelCanvas: HTMLCanvasElement = createCanvas(0, 0);
  private readonly renderer: THREE.WebGLRenderer = new THREE.WebGLRenderer({ antialias: true });
  private readonly controls: OrbitControls;

  constructor(
    private readonly container: HTMLElement,
    { reducedMotion, onViewChange }: { reducedMotion: boolean; onViewChange: () => void },
  ) {
    this.renderer.shadowMap.enabled = true;
    container.append(this.renderer.domElement, this.labelCanvas);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.camera.position.copy(CAMERA_TARGET).add(CAMERA_OFFSET);
    this.controls.target.copy(CAMERA_TARGET);
    this.controls.maxPolarAngle = MAX_POLAR_ANGLE;
    this.controls.minDistance = MIN_CAMERA_DISTANCE;
    this.controls.maxDistance = MAX_CAMERA_DISTANCE;
    this.controls.enableDamping = !reducedMotion;
    this.controls.addEventListener("change", onViewChange);
    this.renderer.domElement.addEventListener("webglcontextrestored", onViewChange);
    this.resize();
  }

  get pixelRatio(): number {
    return this.renderer.getPixelRatio();
  }

  resize(): void {
    const width = this.container.clientWidth || FALLBACK_SIZE_PX.width;
    const height = this.container.clientHeight || FALLBACK_SIZE_PX.height;
    const pixelRatio = Math.min(devicePixelRatio, MAX_PIXEL_RATIO);
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height, false);
    this.labelCanvas.width = width * pixelRatio;
    this.labelCanvas.height = height * pixelRatio;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    const halfAngle = THREE.MathUtils.degToRad(CAMERA_FOV_DEGREES / 2);
    const distance =
      Math.max(VIEW_WIDTH / this.camera.aspect, VIEW_HEIGHT) / (2 * Math.tan(halfAngle));
    this.camera.position.sub(this.controls.target).setLength(distance).add(this.controls.target);
  }

  updateControls(): void {
    this.controls.update();
  }

  render(scene: THREE.Scene): void {
    this.renderer.render(scene, this.camera);
  }

  dispose(): void {
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.labelCanvas.remove();
  }
}
