import type { CSSProperties } from "react";
import { colorFor, faceFile, lookFor } from "../office/colors";

/** An agent's chibi head, from its file in `public/assets/faces`: a role has a file of its own, a custom agent the one of
 *  its hair style. The file takes the colours from here (`--own` the collar, `--skin`, `--hair`), as the office does. */
export default function Avatar(p: { name: string; size?: number }) {
  const { skin, hair } = lookFor(p.name);
  const colours = { "--own": colorFor(p.name), "--skin": skin, "--hair": hair } as CSSProperties;
  return (
    <svg
      className="chibi"
      width={p.size ?? 20}
      height={p.size ?? 20}
      viewBox="0 0 24 24"
      style={colours}
      aria-hidden
      focusable="false"
    >
      <use href={`/assets/faces/${faceFile(p.name)}.svg#face`} />
    </svg>
  );
}
