import type { CSSProperties, ReactNode } from "react";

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

export default function Icon(props: IconProps): ReactNode {
  return (
    <i
      className={props.className ? `icon ${props.className}` : "icon"}
      aria-hidden
      style={{ "--icon": `url(/assets/icons/${props.name}.svg)` } as CSSProperties}
    />
  );
}
