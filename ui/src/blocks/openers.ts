import { createContext, type Provider, useCallback, useContext } from "react";
import { relPath } from "../blocks.ts";
import type { Spot } from "../file_tree.ts";

type FigureOpener = (url: string, title?: string) => void;
type ChangedFileOpener = (file: string) => void;
type FileOpener = (spot: Spot) => void;

const OpenFigureContext = createContext<FigureOpener | null>(null);
export const OpenFigure: Provider<FigureOpener | null> = OpenFigureContext.Provider;
export const useOpenFigure = (): FigureOpener | null => useContext(OpenFigureContext);

const OpenChangedFileContext = createContext<ChangedFileOpener>((): void => {});
export const OpenChangedFile: Provider<ChangedFileOpener> = OpenChangedFileContext.Provider;
export const useOpenChangedFile = (): ChangedFileOpener => useContext(OpenChangedFileContext);

const OpenFileContext = createContext<FileOpener | null>(null);
export const OpenFile: Provider<FileOpener | null> = OpenFileContext.Provider;
export const useOpenFile = (): FileOpener | null => useContext(OpenFileContext);

const RepoRootContext = createContext("");
export const RepoRoot: Provider<string> = RepoRootContext.Provider;
export const useRepoRoot = (): string => useContext(RepoRootContext);

export const useRel = (): ((path: string) => string) => {
  const root = useRepoRoot();
  return useCallback((path: string): string => relPath(path, root), [root]);
};
