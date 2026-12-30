import type { ReactNode } from "react";
import Avatar from "./Avatar.tsx";

export type FaceState = "run" | "need" | "off";
const STATE_LABELS: Record<FaceState, string> = {
  run: "Working",
  need: "Waiting for you",
  off: "At rest",
};
const AVATAR_SHARE_OF_FACE = 0.86;
const DEFAULT_FACE_PX = 32;

type FaceProps = { name: string; size?: number; state?: FaceState };

export default function Face({ name, size = DEFAULT_FACE_PX, state }: FaceProps): ReactNode {
  return (
    <span className="face" style={{ width: size, height: size }}>
      <Avatar name={name} size={Math.round(size * AVATAR_SHARE_OF_FACE)} />
      {state && <i className={state} role="img" aria-label={STATE_LABELS[state]} />}
    </span>
  );
}
