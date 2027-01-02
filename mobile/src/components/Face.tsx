import type { CSSProperties, ReactNode } from "react";
import { colorOf, faceFileOf, lookOf } from "../../../ui/src/office/colors.ts";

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

export default function Face(props: FaceProps): ReactNode {
  const size = props.size ?? 36;
  const avatarSize = Math.round(size * 0.86);
  const { skin, hair } = lookOf(props.name);
  const colours = {
    "--own": colorOf(props.name),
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
        <use href={`/assets/faces/${faceFileOf(props.name)}.svg#face`} />
      </svg>
      {props.state && (
        <i className={props.state} role="img" aria-label={STATE_LABELS[props.state]} />
      )}
    </span>
  );
}
