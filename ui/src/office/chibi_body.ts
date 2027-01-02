import * as THREE from "three";
import { INK } from "./canvas.ts";
import type { Look } from "./colors.ts";
import type { Kit } from "./kit.ts";

export type ChibiBody = {
  readonly legs: THREE.Group[];
  readonly arms: THREE.Group[];
  readonly head: THREE.Group;
  readonly eyes: THREE.Mesh[];
  readonly book: THREE.Group;
  readonly paper: THREE.Group;
};

type BodyPlan = { readonly look: Look; readonly color: string };

const PANTS = "#3f4d62";
const HARDHAT_YELLOW = "#f2b200";
const NECK_Y = 0.95;
const FACE_CENTER_OFFSET = 0.36;
const SIDES = [-1, 1];
const CURLS_PER_ARC = 8;

function buildLegs(kit: Kit, { look }: BodyPlan): THREE.Group[] {
  const isRobot = look.style === "robot";
  return SIDES.map((side) => {
    const leg = new THREE.Group();
    leg.position.set(side * 0.11, 0.4, 0);
    kit.pill(leg, 0.088, 0.36, [0, -0.19, 0], isRobot ? "#b9c3ce" : PANTS);
    kit.ball(leg, 0.1, [0, -0.34, 0.035], isRobot ? "#8d99a6" : INK, [1, 0.6, 1.4]);
    return leg;
  });
}

function buildArms(kit: Kit, { look, color }: BodyPlan): THREE.Group[] {
  return SIDES.map((side) => {
    const arm = new THREE.Group();
    arm.position.set(side * 0.27, 0.86, 0);
    kit.pill(arm, 0.075, 0.34, [0, -0.13, 0], look.style === "robot" ? "#cfd8e1" : color);
    kit.ball(arm, 0.085, [0, -0.32, 0], look.skin);
    return arm;
  });
}

function buildTorso(kit: Kit, rig: THREE.Group, { look, color }: BodyPlan): void {
  if (look.style === "robot") {
    kit.box(rig, [0.5, 0.54, 0.4], [0, 0.66, 0], "#e3e9ef", 0.15);
    kit.box(rig, [0.26, 0.17, 0.04], [0, 0.72, 0.2], color, 0.02);
  } else kit.pill(rig, 0.23, 0.6, [0, 0.66, 0], color).scale.z = 0.86;
}

function buildRobotHead(kit: Kit, head: THREE.Group, { look, color }: BodyPlan): THREE.Mesh[] {
  const faceY = FACE_CENTER_OFFSET;
  kit.box(head, [0.8, 0.68, 0.7], [0, faceY, 0], look.skin, 0.24);
  kit.box(head, [0.62, 0.36, 0.08], [0, faceY + 0.01, 0.325], INK, 0.04);
  const eyes = SIDES.map((side) =>
    kit.ball(head, 0.065, [side * 0.15, faceY + 0.02, 0.365], kit.lit("#6fe3ff"), [1, 1, 0.3]),
  );
  for (const side of SIDES) kit.ball(head, 0.1, [side * 0.4, faceY, 0], look.hair, [0.5, 1, 1]);
  kit.rod(head, 0.016, 0.2, [0, faceY + 0.43, 0], look.hair);
  kit.ball(head, 0.065, [0, faceY + 0.56, 0], color);
  return eyes;
}

function buildFace(kit: Kit, head: THREE.Group, { look }: BodyPlan): THREE.Mesh[] {
  const faceY = FACE_CENTER_OFFSET;
  kit.ball(head, 0.4, [0, faceY, 0], look.skin, [1, 0.93, 0.95]);
  for (const side of SIDES) {
    kit.ball(head, 0.075, [side * 0.385, faceY - 0.03, 0], look.skin, [0.6, 1, 0.9]);
    const cheek: [number, number, number] = [side * 0.25, faceY - 0.11, 0.275];
    kit.ball(head, 0.07, cheek, kit.lit("#ffa3ad"), [1, 0.6, 0.2]).rotation.y = side * 0.7;
    kit.ball(head, 0.018, [side * 0.14 + 0.02, faceY + 0.015, 0.378], kit.lit("#ffffff"));
  }
  const eyes = SIDES.map((side) =>
    kit.ball(head, 0.055, [side * 0.14, faceY - 0.02, 0.35], kit.lit(INK), [1, 1.3, 0.5]),
  );
  const mouthAt: [number, number, number] = [0, faceY - 0.115, 0.358];
  kit.ring(head, 0.045, 0.012, mouthAt, kit.lit("#b3554b"), Math.PI).rotation.z = Math.PI;
  return eyes;
}

function buildCurls(kit: Kit, head: THREE.Group, hair: string): void {
  const faceY = FACE_CENTER_OFFSET;
  for (let i = 0; i < CURLS_PER_ARC * 2; i++) {
    const angle = (Math.PI * ((i % CURLS_PER_ARC) + 0.5)) / CURLS_PER_ARC;
    const backArc = i < CURLS_PER_ARC ? 0 : 1;
    kit.ball(
      head,
      0.14,
      [
        Math.cos(angle) * (0.37 - backArc * 0.07),
        faceY + 0.02 + Math.sin(angle) * (0.36 - backArc * 0.1),
        0.08 - backArc * 0.3,
      ],
      hair,
    );
  }
}

function buildHair(kit: Kit, head: THREE.Group, { look }: BodyPlan): void {
  const faceY = FACE_CENTER_OFFSET;
  const { hair, style } = look;
  const isHardhat = style === "hardhat";
  const cap = kit.cap(
    head,
    0.425,
    isHardhat ? 1.5 : 1.78,
    [0, faceY + (isHardhat ? 0.07 : 0.012), isHardhat ? 0 : -0.01],
    hair,
  );
  cap.rotation.x = isHardhat ? -0.12 : -0.52;
  if (!isHardhat) cap.scale.y *= 0.95;
  if (isHardhat) {
    kit.rod(head, 0.5, 0.045, [0, faceY + 0.1, 0.03], HARDHAT_YELLOW).rotation.x = -0.12;
    kit.ball(head, 0.07, [0, faceY + 0.44, -0.04], HARDHAT_YELLOW, [1, 1, 4]).rotation.x = -0.12;
  } else if (style === "long") {
    kit.ball(head, 0.36, [0, faceY - 0.2, -0.2], hair, [1.12, 1.25, 0.62]);
    for (const side of SIDES) kit.pill(head, 0.085, 0.42, [side * 0.37, faceY - 0.2, 0.03], hair);
  } else if (style === "bun") kit.ball(head, 0.17, [0, faceY + 0.43, -0.12], hair);
  else if (style === "curly") buildCurls(kit, head, hair);
}

function buildAccessories(kit: Kit, head: THREE.Group, { look, color }: BodyPlan): void {
  const faceY = FACE_CENTER_OFFSET;
  if (look.wearsGlasses) {
    for (const side of SIDES) kit.ring(head, 0.1, 0.014, [side * 0.14, faceY - 0.02, 0.385], INK);
    kit.box(head, [0.09, 0.025, 0.02], [0, faceY - 0.02, 0.39], INK, 0.01);
  }
  if (look.wearsHeadphones) {
    kit.ring(head, 0.45, 0.03, [0, faceY, 0], INK, Math.PI);
    for (const side of SIDES)
      kit.ball(head, 0.13, [side * 0.42, faceY - 0.03, 0], color, [0.45, 1, 1]);
  }
}

function buildBook(kit: Kit, color: string): THREE.Group {
  const book = new THREE.Group();
  kit.box(book, [0.44, 0.3, 0.03], [0, 0, 0], color, 0.015);
  kit.box(book, [0.4, 0.26, 0.03], [0, 0, -0.012], "#fffaf0", 0.01);
  book.position.set(0, 0.84, 0.36);
  return book;
}

function buildGatePaper(kit: Kit): THREE.Group {
  const paper = new THREE.Group();
  kit.box(paper, [0.34, 0.44, 0.015], [0, 0, 0], "#ffffff", 0.007);
  for (let i = 0; i < 3; i++) {
    const isShortLine = i === 1;
    kit.box(
      paper,
      [isShortLine ? 0.16 : 0.22, 0.02, 0.006],
      [isShortLine ? -0.03 : 0, 0.1 - i * 0.07, 0.008],
      "#c3ced8",
      0.003,
    );
  }
  kit.ball(paper, 0.035, [0.09, -0.14, 0.006], "#ffc531", [1, 1, 0.3]);
  paper.position.set(0, 0.86, 0.39);
  paper.rotation.x = 0.2;
  return paper;
}

export function buildChibiBody(kit: Kit, rig: THREE.Group, plan: BodyPlan): ChibiBody {
  const head = new THREE.Group();
  const legs = buildLegs(kit, plan);
  const arms = buildArms(kit, plan);
  buildTorso(kit, rig, plan);
  head.position.y = NECK_Y;
  rig.add(...legs, ...arms, head);
  let eyes: THREE.Mesh[];
  if (plan.look.style === "robot") eyes = buildRobotHead(kit, head, plan);
  else {
    eyes = buildFace(kit, head, plan);
    buildHair(kit, head, plan);
    buildAccessories(kit, head, plan);
  }
  const book = buildBook(kit, plan.color);
  const paper = buildGatePaper(kit);
  rig.add(book, paper);
  return { legs, arms, head, eyes, book, paper };
}
