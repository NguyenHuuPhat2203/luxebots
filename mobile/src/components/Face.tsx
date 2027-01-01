import type { CSSProperties } from "react";
import { colorFor, faceFile, lookFor } from "../../../ui/src/office/colors.ts";

/** How an agent stands: working (green), waiting for the human (gold), or at rest (hollow). */
export type FaceState = "run" | "need" | "off";

const STATE_LABELS: Record<FaceState, string> = {
  run: "Working",
  need: "Waiting for you",
  off: "At rest",
};

export interface FaceProps {
  readonly name: string;
  readonly size?: number;
  readonly state?: FaceState;
}

/** Agent avatar from `/assets/faces/<file>.svg#face` with an optional semantic status dot. */
export default function Face(p: FaceProps) {
  const size = p.size ?? 36;
  const avatarSize = Math.round(size * 0.86);
  const { skin, hair } = lookFor(p.name);
  const colours = {
    "--own": colorFor(p.name),
    "--skin": skin,
    "--hair": hair,
  } as CSSProperties;

  return (
    <span className="face" style={{ width: size, height: size }}>
      <svg
        className="chibi"
        width={avatarSize}
        height={avatarSize}
        viewBox="0 0 24 24"
        style={colours}
        aria-hidden="true"
        focusable="false"
      >
        <use href={`/assets/faces/${faceFile(p.name)}.svg#face`} />
      </svg>
      {p.state && <i className={p.state} role="img" aria-label={STATE_LABELS[p.state]} />}
    </span>
  );
}
