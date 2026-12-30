import { useCallback, useMemo } from "react";
import { closeBuffer } from "./editor_buffers.ts";
import {
  after,
  CHAT,
  FIGURE,
  fileTab,
  keep,
  moved,
  openFigure,
  openFile,
  openView,
  readTabs,
  renamed,
  type Tab,
  tabsKey,
  type MiddleView,
} from "./middle_tabs.ts";
import { unsaved } from "./unsaved_text.ts";
import { useStored } from "./useStored.ts";

const NONE: Tab[] = [];

/** The tabs open beside the chat `chat` of `repo`, kept in `localStorage["tabs"]` for each chat; `front` is the one App shows
 *  (a chat that is opened shows itself, so it is not kept). */
export function useTabs(repo: string, chat: string, front: string, setFront: (id: string) => void) {
  const [all, setAll] = useStored("tabs", readTabs, JSON.stringify);
  const key = tabsKey(repo, chat);
  const tabs = all[key] ?? NONE;
  const change = useCallback(
    (fn: (now: Tab[]) => Tab[]) =>
      setAll((every) => {
        const now = every[key] ?? NONE;
        const next = fn(now);
        for (const t of now)
          if (t.kind === "file" && !next.some((x) => x.id === t.id))
            closeBuffer(`${key}|${t.file}`);
        const { [key]: _, ...rest } = every;
        return next.length > 0 ? { ...rest, [key]: next } : rest;
      }),
    [setAll, key],
  );
  const forget = useCallback(
    (gone: string) =>
      setAll((every) => {
        const { [tabsKey(repo, gone)]: its = NONE, ...rest } = every;
        for (const t of its) if (t.kind === "file") closeBuffer(`${tabsKey(repo, gone)}|${t.file}`);
        return rest;
      }),
    [setAll, repo],
  );
  return useMemo(
    () => ({
      tabs,
      /** the chat `gone` was deleted, and its tabs with it */
      forget,
      active: tabs.some((t) => t.id === front) ? front : CHAT,
      show: setFront,
      /** the name its text goes by in `buffers.ts` and `unsaved.ts` */
      buffer: (file: string) => `${key}|${file}`,
      openFile: (file: string, loose: boolean) => {
        change((now) => openFile(now, file, loose));
        setFront(fileTab(file));
      },
      openWeb: (url: string) => {
        const id = `web:${crypto.randomUUID()}`;
        change((now) => [...now, { kind: "web", id, url }]);
        setFront(id);
      },
      openFigure: (url: string, title?: string) => {
        change((now) => openFigure(now, url, title));
        setFront(FIGURE);
      },
      openView: (id: MiddleView) => {
        change((now) => openView(now, id));
        setFront(id);
      },
      keep: (id: string) => change((now) => keep(now, id)),
      moved: (id: string, to: { url?: string; title?: string }) =>
        change((now) => moved(now, id, to)),
      /** what was typed in it and not saved goes along */
      renamed: (file: string, to: string) => {
        const typed = unsaved.get(`${key}|${file}`);
        if (typed) unsaved.put(`${key}|${to}`, typed);
        change((now) => renamed(now, file, to));
        if (front === fileTab(file)) setFront(fileTab(to));
      },
      close: (id: string) => {
        if (front === id) setFront(after(tabs, id));
        change((now) => now.filter((t) => t.id !== id));
      },
    }),
    [tabs, front, setFront, change, key, forget],
  );
}

export type Tabs = ReturnType<typeof useTabs>;
