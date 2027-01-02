export type Pose =
  | "idle"
  | "walk"
  | "sit"
  | "read"
  | "write"
  | "type"
  | "hold"
  | "pick"
  | "nod"
  | "shrug";

export type Limbs = {
  leftArmForward: number;
  leftArmSide: number;
  rightArmForward: number;
  rightArmSide: number;
  leftLeg: number;
  rightLeg: number;
  headNod: number;
  headTurn: number;
  headTilt: number;
  lift: number;
  lean: number;
};

export const SEATED_LIFT = 0.2;
const SEATED_LEG_ANGLE = -1.45;

export function restingLimbs(): Limbs {
  return {
    leftArmForward: 0,
    leftArmSide: 0,
    rightArmForward: 0,
    rightArmSide: 0,
    leftLeg: 0,
    rightLeg: 0,
    headNod: 0,
    headTurn: 0,
    headTilt: 0,
    lift: 0,
    lean: 0,
  };
}

export const JOINTS = Object.keys(restingLimbs()) as (keyof Limbs)[];

type PoseState = { readonly time: number; readonly isSitting: boolean };
type PoseWriter = (limbs: Limbs, state: PoseState) => void;

function holdArms(limbs: Limbs, forward: number, side: number): void {
  limbs.leftArmForward = limbs.rightArmForward = forward;
  limbs.leftArmSide = side;
  limbs.rightArmSide = -side;
}

function sitDown(limbs: Limbs, isSitting: boolean): void {
  if (!isSitting) return;
  limbs.leftLeg = limbs.rightLeg = SEATED_LEG_ANGLE;
  limbs.lift = SEATED_LIFT;
}

const POSES: Record<Pose, PoseWriter> = {
  idle: (limbs: Limbs, { time }: PoseState) => {
    holdArms(limbs, 0, -0.12);
    limbs.headTurn = Math.sin(time * 0.7) * 0.15;
    limbs.lift = Math.sin(time * 2) * 0.008;
  },
  walk: (limbs: Limbs, { time }: PoseState) => {
    const swing = Math.sin(time * 10);
    holdArms(limbs, 0, -0.1);
    limbs.leftArmForward = swing * 0.7;
    limbs.rightArmForward = -swing * 0.7;
    limbs.leftLeg = -swing * 0.6;
    limbs.rightLeg = swing * 0.6;
    limbs.lift = Math.abs(Math.cos(time * 10)) * 0.04;
    limbs.lean = 0.06;
  },
  sit: (limbs: Limbs, { time, isSitting }: PoseState) => {
    holdArms(limbs, isSitting ? -0.5 : 0, -0.1);
    sitDown(limbs, isSitting);
    limbs.headTurn = Math.sin(time * 0.8) * 0.2;
  },
  type: (limbs: Limbs, { time, isSitting }: PoseState) => {
    holdArms(limbs, -1.05, 0.25);
    limbs.leftArmForward += Math.sin(time * 14) * 0.1;
    limbs.rightArmForward += Math.cos(time * 13) * 0.1;
    sitDown(limbs, isSitting);
    limbs.headNod = 0.22;
    limbs.lean = 0.05;
  },
  read: (limbs: Limbs, { time, isSitting }: PoseState) => {
    holdArms(limbs, -1.2, 0.4);
    sitDown(limbs, isSitting);
    limbs.headNod = 0.36 + Math.sin(time * 2) * 0.03;
  },
  write: (limbs: Limbs, { time, isSitting }: PoseState) => {
    holdArms(limbs, -1.2, 0.4);
    limbs.rightArmForward = -1.05 + Math.sin(time * 9) * 0.07;
    limbs.rightArmSide = -0.55 + Math.cos(time * 9) * 0.1;
    sitDown(limbs, isSitting);
    limbs.headNod = 0.4;
    limbs.lean = 0.05;
  },
  hold: (limbs: Limbs, { time }: PoseState) => {
    holdArms(limbs, -1.15, 0.35);
    limbs.headTurn = Math.sin(time * 1.5) * 0.35;
  },
  pick: (limbs: Limbs) => {
    holdArms(limbs, -0.1, -0.1);
    limbs.rightArmForward = -2.5;
    limbs.headNod = -0.3;
  },
  nod: (limbs: Limbs, { time }: PoseState) => {
    holdArms(limbs, 0, -0.12);
    limbs.headNod = (Math.sin(time * 8) + 1) * 0.2;
  },
  shrug: (limbs: Limbs, { time }: PoseState) => {
    holdArms(limbs, 0, -1);
    limbs.headTilt = Math.sin(time * 5) * 0.15;
    limbs.lift = 0.03;
  },
};

export function writeTargetLimbs(limbs: Limbs, pose: Pose, state: PoseState): void {
  for (const joint of JOINTS) limbs[joint] = 0;
  POSES[pose](limbs, state);
}
