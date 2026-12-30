export type FloorPoint = { x: number; z: number };
export type Spot = FloorPoint & { yaw: number; exit?: FloorPoint };
export type DeskSpot = Spot & { deskCenter: FloorPoint };

export const AISLE_Z = 5.4;
export const BACK_LANE_Z = -6;
export const EXIT_LANE_X = 8;
export const ROOM = { minX: -9, maxX: 9, minZ: -7, maxZ: 6.5 };
export const WALL_HEIGHT = 2.6;
export const DOOR_Z = -3.6;
export const SHELF_X = -6.8;
export const MEETING_TABLE: FloorPoint = { x: 5.6, z: 3.2 };

export const DESK_POSITIONS: Record<string, FloorPoint> = {
  "tech-lead": { x: -1, z: -4 },
  "business-analyst": { x: -4, z: -0.5 },
  "devops-engineer": { x: -1, z: -0.5 },
  "ai-engineer": { x: 2, z: -0.5 },
  "software-engineer": { x: -4, z: 2.5 },
  "ui-engineer": { x: -1, z: 2.5 },
  "quality-assurance": { x: 2, z: 2.5 },
};
export const GUEST_DESK_POSITIONS: readonly FloorPoint[] = [
  { x: 2, z: -4 },
  { x: 5, z: -4 },
  { x: -4, z: -4 },
  { x: -7, z: -0.5 },
];

const SAME_COLUMN_X = 0.3;

export function route(origin: Spot, destination: Spot): FloorPoint[] {
  const start = origin.exit ?? origin;
  const end = destination.exit ?? destination;
  const path: FloorPoint[] = origin.exit ? [origin.exit] : [];
  if (Math.abs(start.x - end.x) >= SAME_COLUMN_X) {
    const cost = (laneZ: number): number => Math.abs(start.z - laneZ) + Math.abs(end.z - laneZ);
    const lane = cost(BACK_LANE_Z) < cost(AISLE_Z) ? BACK_LANE_Z : AISLE_Z;
    path.push({ x: start.x, z: lane }, { x: end.x, z: lane });
  }
  if (destination.exit) path.push(destination.exit);
  path.push({ x: destination.x, z: destination.z });
  return path;
}
