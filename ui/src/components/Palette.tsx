import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import type { CommandRow } from "../../../src/core/wire.ts";

type PaletteProps = {
  id: string;
  hits: readonly CommandRow[];
  activeIndex: number;
  onPick: (command: string) => void;
};

type PaletteOptionProps = {
  elementId: string;
  row: CommandRow;
  isActive: boolean;
  onPick: (command: string) => void;
};

function PaletteOption({ elementId, row, isActive, onPick }: PaletteOptionProps): ReactNode {
  const [command, args, about] = row;
  return (
    <li
      id={elementId}
      role="option"
      aria-selected={isActive}
      className={isActive ? "active" : ""}
      onMouseDown={(event: ReactMouseEvent): void => {
        event.preventDefault();
        onPick(command);
      }}
    >
      <b>{command}</b>
      <span>{args ? `${args} · ${about}` : about}</span>
    </li>
  );
}

export default function Palette({ id, hits, activeIndex, onPick }: PaletteProps): ReactNode {
  return (
    <ul className="palette" role="listbox" id={id}>
      {hits.map((row, i) => (
        <PaletteOption
          key={row[0]}
          elementId={`${id}-${i}`}
          row={row}
          isActive={i === activeIndex}
          onPick={onPick}
        />
      ))}
    </ul>
  );
}
