import type { MouseEvent, ReactNode } from "react";
import Icon from "./Icon.tsx";

type FilePickerProps = {
  id: string;
  files: string[];
  chosenIndex: number;
  onPick: (path: string) => void;
};

export default function FilePicker({
  id,
  files,
  chosenIndex: chosen,
  onPick,
}: FilePickerProps): ReactNode {
  return (
    <ul className="palette files" role="listbox" id={id} aria-label="Files">
      {files.map((file: string, index: number) => (
        <li
          key={file}
          id={`${id}-${index}`}
          role="option"
          aria-selected={index === chosen}
          className={index === chosen ? "active" : ""}
          onMouseDown={(event: MouseEvent): void => {
            event.preventDefault();
            onPick(file);
          }}
        >
          <Icon name="file-search" />
          <b>{file}</b>
        </li>
      ))}
    </ul>
  );
}
