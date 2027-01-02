import type { CSSProperties, ReactNode } from "react";
import { colorOf, faceFileOf, lookOf } from "../office/colors";

const DEFAULT_SIZE_PX = 20;

type AvatarProps = { name: string; size?: number; color?: string };

export default function Avatar({
  name,
  size = DEFAULT_SIZE_PX,
  color = colorOf(name),
}: AvatarProps): ReactNode {
  const { skin, hair } = lookOf(name);
  const colours: CSSProperties & Record<`--${string}`, string> = {
    "--own": color,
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
      <use href={`/assets/faces/${faceFileOf(name)}.svg#face`} />
    </svg>
  );
}
