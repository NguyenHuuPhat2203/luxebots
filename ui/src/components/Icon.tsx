import type { CSSProperties } from "react";

/** SVG asset from public/assets/icons (Lucide, ISC), painted in the text colour via CSS mask. */
export type IconName =
  | "sun"
  | "moon"
  | "chart-line"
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
  | "ellipsis"
  | "arrow-up"
  | "arrow-down"
  | "refresh-cw"
  | "tag"
  | "square"
  | "plus"
  | "image"
  | "copy"
  | "chevron-down"
  | "list-checks"
  | "list-tree"
  | "at-sign"
  | "keyboard"
  | "pencil"
  | "trash-2"
  | "terminal"
  | "file-pen"
  | "file-search"
  | "globe"
  | "bot"
  | "circle"
  | "circle-check"
  | "circle-x"
  | "circle-dot"
  | "loader-circle"
  | "clock"
  | "triangle-alert"
  | "git-branch"
  | "eye"
  | "panel-left"
  | "panel-right"
  | "chevron-left"
  | "rotate-ccw"
  | "log-out"
  | "sliders-horizontal"
  | "minus"
  | "maximize"
  | "download"
  | "file"
  | "file-plus"
  | "crosshair"
  | "users-round"
  | "files"
  | "building-2"
  | "git-graph";

export default function Icon({ name }: { name: IconName }) {
  return (
    <i
      className="icon"
      aria-hidden
      style={{ "--icon": `url(/assets/icons/${name}.svg)` } as CSSProperties}
    />
  );
}
