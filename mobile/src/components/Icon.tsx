import type { CSSProperties } from "react";

/** SVG asset from ui/public/assets/icons (Lucide, ISC), painted in currentColor via CSS mask. */
export type IconName =
  | "arrow-down"
  | "arrow-up"
  | "at-sign"
  | "bell"
  | "book-open"
  | "bot"
  | "check"
  | "chevron-down"
  | "chevron-left"
  | "chevron-right"
  | "circle"
  | "circle-check"
  | "circle-dot"
  | "circle-x"
  | "clock"
  | "copy"
  | "corner-down-right"
  | "crosshair"
  | "download"
  | "ellipsis"
  | "eye"
  | "file"
  | "file-pen"
  | "file-search"
  | "git-branch"
  | "globe"
  | "hand"
  | "hourglass"
  | "image"
  | "keyboard"
  | "list-checks"
  | "list-tree"
  | "loader-circle"
  | "log-out"
  | "maximize"
  | "minus"
  | "moon"
  | "panel-left"
  | "panel-right"
  | "pencil"
  | "plug"
  | "plus"
  | "refresh-cw"
  | "rotate-ccw"
  | "search"
  | "settings"
  | "sliders-horizontal"
  | "square"
  | "sun"
  | "tag"
  | "terminal"
  | "trash-2"
  | "triangle-alert"
  | "wrench"
  | "x";

export interface IconProps {
  readonly name: IconName;
  readonly className?: string;
}

export default function Icon(p: IconProps) {
  return (
    <i
      className={p.className ? `icon ${p.className}` : "icon"}
      aria-hidden
      style={{ "--icon": `url(/assets/icons/${p.name}.svg)` } as CSSProperties}
    />
  );
}
