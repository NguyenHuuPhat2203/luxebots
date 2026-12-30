import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import type { CommandRow } from "../../../src/core/wire.ts";

type PaletteProps = {
  id: string;
  hits: readonly CommandRow[];
  activeIndex: number;
  pick: (command: string) => void;
};

type PaletteOptionProps = {
  elementId: string;
  row: CommandRow;
  isActive: boolean;
  pick: (command: string) => void;
};

function PaletteOption({ elementId, row, isActive, pick }: PaletteOptionProps): ReactNode {
  const [command, args, about] = row;
  const optionProps = {
    role: "option",
    "aria-selected": isActive,
    onMouseDown: (event: ReactMouseEvent): void => {
      event.preventDefault();
      pick(command);
    },
  };
  return (
    <li id={elementId} {...optionProps} className={isActive ? "active" : ""}>
      <b>{command}</b>
      <span>{args ? `${args} · ${about}` : about}</span>
    </li>
  );
}

export default function Palette({ id, hits, activeIndex, pick }: PaletteProps): ReactNode {
  const listProps = { role: "listbox", id };
  return (
    <ul className="palette" {...listProps}>
      {hits.map((row, i) => (
        <PaletteOption
          key={row[0]}
          elementId={`${id}-${i}`}
          row={row}
          isActive={i === activeIndex}
          pick={pick}
        />
      ))}
    </ul>
  );
}
