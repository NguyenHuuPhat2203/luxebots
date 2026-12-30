import type { Chibi } from "./chibi.ts";
import type { Pose } from "./chibi_poses.ts";
import type { Action, Label } from "./director.ts";
import { type FloorPoint, route, type Spot } from "./floor_plan.ts";
import type { World } from "./world.ts";

export type Step =
  | { walk: FloorPoint[]; destination: Spot }
  | { pose: Pose; seconds: number; isLaptopOpen?: boolean; isBookOpen?: boolean }
  | { remove: true }
  | { face: number };

export type OfficeFigure = {
  readonly chibi: Chibi;
  readonly role: string;
  readonly isSubagent: boolean;
  readonly home: Spot;
  readonly besideDesk: Spot;
  walkingTo: Spot;
  queue: Action[];
  steps: Step[];
  secondsLeft: number;
  isPoseStarted: boolean;
  readonly slot: number;
  label: Label | null;
};

const PICK_SECONDS = 0.9;
const GATE_HOLD_SECONDS = 600;
const RELEASE_SECONDS = 1.2;
const ARRIVAL_SECONDS = 0.4;
const DESK_POSE_SECONDS = { read: 2.4, write: 2.6, type: 2.4 };
const FETCHED_READ_SECONDS = 2.6;

function restingPose(figure: OfficeFigure): Pose {
  return figure.isSubagent ? "idle" : "sit";
}

function walkSteps(origin: Spot, destination: Spot): Step[] {
  return [{ walk: route(origin, destination), destination }, { face: destination.yaw }];
}

function atDesk(figure: OfficeFigure, work: Step): Step[] {
  return [work, { pose: restingPose(figure), seconds: 0 }];
}

function fetchSteps(figure: OfficeFigure, world: World): Step[] {
  return [
    ...walkSteps(figure.walkingTo, world.shelf),
    { pose: "pick", seconds: PICK_SECONDS },
    ...walkSteps(world.shelf, figure.home),
    ...atDesk(figure, { pose: "read", seconds: FETCHED_READ_SECONDS, isBookOpen: true }),
  ];
}

function gateSteps(figure: OfficeFigure, world: World, others: OfficeFigure[]): Step[] {
  const isTaken = (candidate: Spot): boolean =>
    others.some((other) => other !== figure && other.walkingTo === candidate);
  const place =
    world.meetingPlaces.find((candidate) => !isTaken(candidate)) ?? world.meetingPlaces[0];
  return [
    ...walkSteps(figure.walkingTo, place),
    { pose: "hold", seconds: GATE_HOLD_SECONDS },
    ...walkSteps(place, figure.home),
    { pose: restingPose(figure), seconds: 0 },
  ];
}

function idleSteps(figure: OfficeFigure, isStanding: boolean): Step[] {
  const { besideDesk, home } = figure;
  if (isStanding)
    return [
      { walk: [besideDesk], destination: besideDesk },
      { face: besideDesk.yaw },
      { pose: "idle", seconds: 0 },
    ];
  if (figure.walkingTo === home) return [];
  return [{ walk: [home], destination: home }, { face: home.yaw }, { pose: "sit", seconds: 0 }];
}

export function releaseSteps(figure: OfficeFigure, { approved }: { approved: boolean }): Step[] {
  return [
    { pose: approved ? "nod" : "shrug", seconds: RELEASE_SECONDS },
    ...walkSteps(figure.walkingTo, figure.home),
    { pose: restingPose(figure), seconds: 0 },
  ];
}

export function stepsFor(
  figure: OfficeFigure,
  action: Action,
  { world, figures }: { world: World; figures: () => OfficeFigure[] },
): Step[] {
  switch (action.kind) {
    case "enter":
      return [
        ...walkSteps(figure.walkingTo, figure.home),
        { pose: "idle", seconds: ARRIVAL_SECONDS },
      ];
    case "leave":
      return [...walkSteps(figure.walkingTo, world.door), { remove: true }];
    case "fetch":
      return fetchSteps(figure, world);
    case "read":
    case "write": {
      const seconds = DESK_POSE_SECONDS[action.kind];
      return atDesk(figure, { pose: action.kind, seconds, isBookOpen: true });
    }
    case "type": {
      const seconds = DESK_POSE_SECONDS.type;
      return atDesk(figure, { pose: "type", seconds, isLaptopOpen: true });
    }
    case "gate":
      return gateSteps(figure, world, figures());
    case "idle":
      return idleSteps(figure, action.isStanding);
    default:
      return [];
  }
}
