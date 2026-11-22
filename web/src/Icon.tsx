import type { CSSProperties } from "react";

/** SVG asset from public/assets/icons (Lucide, ISC), painted in the text colour via CSS mask. */
export type IconName =
  | "sun"
  | "moon"
  | "check"
  | "x"
  | "chevron-right"
  | "wrench"
  | "hourglass"
  | "corner-down-right"
  | "bell"
  | "search"
  | "book-open"
  | "plug"
  | "settings"
  | "ellipsis";

export default function Icon({ name }: { name: IconName }) {
  return (
    <i
      className="icon"
      aria-hidden
      style={{ "--icon": `url(/assets/icons/${name}.svg)` } as CSSProperties}
    />
  );
}
