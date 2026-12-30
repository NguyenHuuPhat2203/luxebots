import type { CSSProperties, ReactNode } from "react";
import { colorFor, faceFile, lookFor } from "../office/colors";

const DEFAULT_SIZE_PX = 20;

type AvatarProps = { name: string; size?: number };

export default function Avatar({ name, size = DEFAULT_SIZE_PX }: AvatarProps): ReactNode {
  const { skin, hair } = lookFor(name);
  const colours: CSSProperties & Record<`--${string}`, string> = {
    "--own": colorFor(name),
    "--skin": skin,
    "--hair": hair,
  };
  return (
    <svg
      className="chibi"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      style={colours}
      aria-hidden
      focusable="false"
    >
      <use href={`/assets/faces/${faceFile(name)}.svg#face`} />
    </svg>
  );
}
