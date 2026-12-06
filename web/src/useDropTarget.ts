import {
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  useState,
} from "react";
import { imageFiles } from "./compose";

/** A drop target for images: `over` says a file is held above it; spread `drop` on the element, and `paste` on the field
 *  that takes a paste. Image files go to `add`; anything else is left to the browser. */
export function useDropTarget(add: (files: File[]) => void) {
  const [over, setOver] = useState(false);
  const drop = {
    onDragOver: (e: ReactDragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setOver(true);
    },
    onDragLeave: (e: ReactDragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false);
    },
    onDrop: (e: ReactDragEvent) => {
      setOver(false);
      const dropped = imageFiles(e.dataTransfer.files);
      if (dropped.length === 0) return;
      e.preventDefault();
      add(dropped);
    },
  };
  const paste = (e: ReactClipboardEvent) => {
    const pasted = imageFiles(e.clipboardData.files);
    if (pasted.length === 0) return;
    e.preventDefault();
    add(pasted);
  };
  return { over, drop, paste };
}
