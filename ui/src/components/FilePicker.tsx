import type { AriaAttributes, MouseEvent, ReactNode } from "react";
import Icon from "./Icon.tsx";

const LISTBOX = { role: "listbox" } as const;
const optionProps = (isChosen: boolean): AriaAttributes & { role: "option" } => ({
  role: "option",
  "aria-selected": isChosen,
});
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
    <ul className="palette files" {...LISTBOX} id={id} aria-label="Files">
      {files.map((file: string, index: number) => (
        <li
          key={file}
          id={`${id}-${index}`}
          {...optionProps(index === chosen)}
          tabIndex={-1}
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
