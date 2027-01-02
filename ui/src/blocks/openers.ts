import { createContext, type Provider, useCallback, useContext } from "react";
import { relPath } from "../blocks.ts";
import type { Spot } from "../file_tree.ts";

type FigureOpener = (url: string, title?: string) => void;
type ChangedFileOpener = (file: string) => void;
type FileOpener = (spot: Spot) => void;

const OpenFigureContext = createContext<FigureOpener | null>(null);
export const OpenFigureProvider: Provider<FigureOpener | null> = OpenFigureContext.Provider;
export const useOpenFigure = (): FigureOpener | null => useContext(OpenFigureContext);

const OpenChangedFileContext = createContext<ChangedFileOpener>((): void => {});
export const OpenChangedFileProvider: Provider<ChangedFileOpener> = OpenChangedFileContext.Provider;
export const useOpenChangedFile = (): ChangedFileOpener => useContext(OpenChangedFileContext);

const OpenFileContext = createContext<FileOpener | null>(null);
export const OpenFileProvider: Provider<FileOpener | null> = OpenFileContext.Provider;
export const useOpenFile = (): FileOpener | null => useContext(OpenFileContext);

type SourceChat = { chat: string; ask: (text: string) => void };

const SourceChatContext = createContext<SourceChat | null>(null);
export const SourceChatProvider: Provider<SourceChat | null> = SourceChatContext.Provider;
export const useSourceChat = (): SourceChat | null => useContext(SourceChatContext);

const RepoRootContext = createContext("");
export const RepoRootProvider: Provider<string> = RepoRootContext.Provider;
export const useRepoRoot = (): string => useContext(RepoRootContext);

export const useRel = (): ((path: string) => string) => {
  const root = useRepoRoot();
  return useCallback((path: string): string => relPath(path, root), [root]);
};
