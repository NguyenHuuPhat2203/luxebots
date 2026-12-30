import { type Dispatch, type SetStateAction, useCallback, useMemo } from "react";
import { closeBuffer } from "./editor_buffers.ts";
import {
  tabAfterClosing,
  CHAT,
  FIGURE,
  fileTab,
  keepTab,
  type MiddleView,
  moved,
  openFigure,
  openFile,
  openView,
  readTabs,
  renamed,
  type Tab,
  tabsKey,
} from "./middle_tabs.ts";
import { unsaved } from "./unsaved_text.ts";
import { useStored } from "./useStored.ts";

const NO_TABS: Tab[] = [];

export type Tabs = {
  tabs: Tab[];
  forget: (chat: string) => void;
  active: string;
  show: (id: string) => void;
  buffer: (file: string) => string;
  openFile: (file: string, loose: boolean) => void;
  openWeb: (url: string) => void;
  openFigure: (url: string, title?: string) => void;
  openView: (id: MiddleView) => void;
  keep: (id: string) => void;
  moved: (id: string, target: { url?: string; title?: string }) => void;
  renamed: (file: string, newName: string) => void;
  close: (id: string) => void;
};

type TabStore = {
  tabs: Tab[];
  change: (update: (tabs: Tab[]) => Tab[]) => void;
  forget: (chat: string) => void;
};

const bufferKey = (chatKey: string, file: string): string => `${chatKey}|${file}`;

function closeBuffers(chatKey: string, closed: readonly Tab[], kept: readonly Tab[]): void {
  for (const tab of closed)
    if (tab.kind === "file" && !kept.some((other) => other.id === tab.id))
      closeBuffer(bufferKey(chatKey, tab.file));
}

function useTabStore(repo: string, chat: string): TabStore {
  const [all, setAll] = useStored("tabs", readTabs, JSON.stringify);
  const key = tabsKey(repo, chat);
  const change = useCallback(
    (update: (tabs: Tab[]) => Tab[]): void =>
      setAll((every) => {
        const current = every[key] ?? NO_TABS;
        const next = update(current);
        closeBuffers(key, current, next);
        const { [key]: _, ...rest } = every;
        return next.length > 0 ? { ...rest, [key]: next } : rest;
      }),
    [setAll, key],
  );
  const forget = useCallback(
    (gone: string): void =>
      setAll((every) => {
        const goneKey = tabsKey(repo, gone);
        const { [goneKey]: its = NO_TABS, ...rest } = every;
        closeBuffers(goneKey, its, NO_TABS);
        return rest;
      }),
    [setAll, repo],
  );
  return { tabs: all[key] ?? NO_TABS, change, forget };
}

type Wiring = TabStore & {
  chatKey: string;
  front: string;
  setFront: Dispatch<SetStateAction<string>> | ((id: string) => void);
};

type Openers = Pick<Tabs, "openFile" | "openWeb" | "openFigure" | "openView">;

function openers({ change, setFront }: Wiring): Openers {
  return {
    openFile: (file: string, loose: boolean) => {
      change((tabs) => openFile(tabs, file, loose));
      setFront(fileTab(file));
    },
    openWeb: (url: string) => {
      const id = `web:${crypto.randomUUID()}`;
      change((tabs) => [...tabs, { kind: "web", id, url }]);
      setFront(id);
    },
    openFigure: (url: string, title?: string) => {
      change((tabs) => openFigure(tabs, url, title));
      setFront(FIGURE);
    },
    openView: (id: MiddleView) => {
      change((tabs) => openView(tabs, id));
      setFront(id);
    },
  };
}

type Changers = Pick<Tabs, "keep" | "moved" | "renamed" | "close">;

function changers({ tabs, change, front, setFront, chatKey }: Wiring): Changers {
  return {
    keep: (id: string) => change((current) => keepTab(current, id)),
    moved: (id: string, target: { url?: string; title?: string }) =>
      change((current) => moved(current, id, target)),
    renamed: (file: string, newName: string) => {
      const typed = unsaved.get(bufferKey(chatKey, file));
      if (typed) unsaved.put(bufferKey(chatKey, newName), typed);
      change((current) => renamed(current, file, newName));
      if (front === fileTab(file)) setFront(fileTab(newName));
    },
    close: (id: string) => {
      if (front === id) setFront(tabAfterClosing(tabs, id));
      change((current) => current.filter((tab) => tab.id !== id));
    },
  };
}

export function useTabs(
  repo: string,
  chat: string,
  front: string,
  setFront: (id: string) => void,
): Tabs {
  const { tabs, change, forget } = useTabStore(repo, chat);
  const chatKey = tabsKey(repo, chat);
  return useMemo(() => {
    const wiring: Wiring = { tabs, change, forget, chatKey, front, setFront };
    return {
      tabs,
      forget,
      active: tabs.some((tab) => tab.id === front) ? front : CHAT,
      show: setFront,
      buffer: (file: string): string => bufferKey(chatKey, file),
      ...openers(wiring),
      ...changers(wiring),
    };
  }, [tabs, front, setFront, change, chatKey, forget]);
}
