import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useEffect,
  useRef,
  useState,
} from "react";
import type { FigureTool, OpenPart } from "./figure_parts.ts";
import type { Edits } from "./useEdits.ts";

export type FigureTools = {
  tool: FigureTool | null;
  setTool: (tool: FigureTool | null) => void;
  openPart: OpenPart | null;
  setOpenPart: Dispatch<SetStateAction<OpenPart | null>>;
  joinFrom: string | null;
  setJoinFrom: (box: string | null) => void;
  isAsText: boolean;
  toggleAsText: () => void;
  pick: (tool: FigureTool) => void;
};

export function useFigureTools(noteKey: string): FigureTools {
  const [tool, setTool] = useState<FigureTool | null>(null);
  const [openPart, setOpenPart] = useState<OpenPart | null>(null);
  const [joinFrom, setJoinFrom] = useState<string | null>(null);
  const [isAsText, setAsText] = useState(false);
  const [notedKey, setNotedKey] = useState(noteKey);
  if (notedKey !== noteKey) {
    setNotedKey(noteKey);
    setOpenPart(null);
    setJoinFrom(null);
  }
  const toggleAsText = (): void => {
    setOpenPart(null);
    setAsText(!isAsText);
  };
  const pick = (next: FigureTool): void => {
    setOpenPart(null);
    setJoinFrom(null);
    setTool(tool === next ? null : next);
  };
  return {
    tool,
    setTool,
    openPart,
    setOpenPart,
    joinFrom,
    setJoinFrom,
    isAsText,
    toggleAsText,
    pick,
  };
}

type FigureKeyArguments = {
  isEditable: boolean;
  tools: FigureTools;
  edits: Edits;
  root: RefObject<HTMLDivElement | null>;
};

function onFigureKey(event: KeyboardEvent, { tools, edits, root }: FigureKeyArguments): void {
  const target = event.target as Element | null;
  if (target?.closest?.("input, textarea, [contenteditable], .monaco-editor")) return;
  const key = event.key.toLowerCase();
  const isHistory = (event.ctrlKey || event.metaKey) && (key === "z" || key === "y");
  const isDelete = event.key === "Delete" || event.key === "Backspace";
  if (event.key === "Escape" && tools.tool && !tools.openPart) {
    tools.setTool(null);
    tools.setJoinFrom(null);
  } else if (isHistory) {
    tools.setOpenPart(null);
    (key === "y" || event.shiftKey ? edits.redo : edits.undo)?.();
  } else if (isDelete && tools.openPart) {
    root.current?.querySelector<HTMLButtonElement>(".part-delete")?.click();
  } else return;
  event.preventDefault();
}

export function useFigureKeys(args: FigureKeyArguments): void {
  const latest = useRef(args);
  latest.current = args;
  const { isEditable } = args;
  useEffect((): (() => void) | undefined => {
    if (!isEditable) return;
    const onKeyDown = (event: KeyboardEvent): void => onFigureKey(event, latest.current);
    document.addEventListener("keydown", onKeyDown, true);
    return (): void => document.removeEventListener("keydown", onKeyDown, true);
  }, [isEditable]);
}
