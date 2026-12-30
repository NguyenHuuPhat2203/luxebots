import {
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  useState,
} from "react";
import { attachable } from "./composer";

export type DropTarget = {
  over: boolean;
  drop: {
    onDragOver: (event: ReactDragEvent) => void;
    onDragLeave: (event: ReactDragEvent) => void;
    onDrop: (event: ReactDragEvent) => void;
  };
  paste: (event: ReactClipboardEvent) => void;
};

export function useDropTarget(add: (files: File[]) => void): DropTarget {
  const [over, setOver] = useState(false);
  const drop: DropTarget["drop"] = {
    onDragOver: (event: ReactDragEvent): void => {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      setOver(true);
    },
    onDragLeave: (event: ReactDragEvent): void => {
      if (!event.currentTarget.contains(event.relatedTarget as Node)) setOver(false);
    },
    onDrop: (event: ReactDragEvent): void => {
      setOver(false);
      const dropped = attachable(event.dataTransfer.files);
      if (dropped.length === 0) return;
      event.preventDefault();
      add(dropped);
    },
  };
  const paste = (event: ReactClipboardEvent): void => {
    const pasted = attachable(event.clipboardData.files);
    if (pasted.length === 0) return;
    event.preventDefault();
    add(pasted);
  };
  return { over, drop, paste };
}
