export const VIEWS = { graph: "Git graph", office: "Office" } as const;
export type MiddleView = keyof typeof VIEWS;

export const FIGURE: string = "figure";

export type Tab =
  | { kind: "file"; id: string; file: string; loose?: boolean }
  | { kind: "web"; id: string; url: string; title?: string }
  | { kind: "figure"; id: string; url: string; title?: string }
  | { kind: "view"; id: MiddleView };

export const CHAT: string = "chat";

export const fileTab = (file: string): string => `file:${file}`;

export function openFile(tabs: readonly Tab[], file: string, loose: boolean): Tab[] {
  const id = fileTab(file);
  if (tabs.some((tab) => tab.id === id)) return loose ? [...tabs] : keepTab(tabs, id);
  const opened: Tab = { kind: "file", id, file, ...(loose ? { loose } : {}) };
  const looseIndex = loose ? tabs.findIndex((tab) => tab.kind === "file" && tab.loose) : -1;
  return looseIndex < 0 ? [...tabs, opened] : tabs.with(looseIndex, opened);
}

export const openView = (tabs: readonly Tab[], id: MiddleView): Tab[] =>
  tabs.some((tab) => tab.id === id) ? [...tabs] : [...tabs, { kind: "view", id }];

export function openFigure(tabs: readonly Tab[], url: string, title?: string): Tab[] {
  const index = tabs.findIndex((tab) => tab.id === FIGURE);
  const figure: Tab = { kind: "figure", id: FIGURE, url, title };
  return index < 0 ? [...tabs, figure] : tabs.with(index, figure);
}

export const keepTab = (tabs: readonly Tab[], id: string): Tab[] =>
  tabs.map((tab) =>
    tab.id === id && tab.kind === "file" && tab.loose ? { ...tab, loose: false } : tab,
  );

export const moved = (
  tabs: readonly Tab[],
  id: string,
  change: { url?: string; title?: string },
): Tab[] => tabs.map((tab) => (tab.id === id && tab.kind === "web" ? { ...tab, ...change } : tab));

export const renamed = (tabs: readonly Tab[], file: string, newFile: string): Tab[] => {
  const oldId = fileTab(file);
  if (!tabs.some((tab) => tab.id === oldId)) return [...tabs];
  const newId = fileTab(newFile);
  const withoutGoneFile = tabs.filter((tab) => tab.id !== newId);
  return withoutGoneFile.map((tab) =>
    tab.id === oldId ? { ...tab, kind: "file", id: newId, file: newFile } : tab,
  );
};

export function tabAfterClosing(tabs: readonly Tab[], id: string): string {
  const index = tabs.findIndex((tab) => tab.id === id);
  return (tabs[index + 1] ?? tabs[index - 1])?.id ?? CHAT;
}

const baseName = (file: string): string => file.slice(file.lastIndexOf("/") + 1);

type TabName = { name: string; folder: string };

function tabName(tab: Tab, openBaseNames: readonly string[]): TabName {
  if (tab.kind === "view") return { name: VIEWS[tab.id], folder: "" };
  if (tab.kind === "figure") return { name: tab.title || "Figure", folder: "" };
  if (tab.kind === "web")
    return { name: tab.title || URL.parse(tab.url)?.host || "New page", folder: "" };
  const name = baseName(tab.file);
  const hasTwin = openBaseNames.indexOf(name) !== openBaseNames.lastIndexOf(name);
  return { name, folder: hasTwin ? tab.file.slice(0, -name.length - 1) || "." : "" };
}

export function names(tabs: readonly Tab[]): TabName[] {
  const openBaseNames = tabs.flatMap((tab) => (tab.kind === "file" ? [baseName(tab.file)] : []));
  return tabs.map((tab) => tabName(tab, openBaseNames));
}

function parsedOrNull(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function readTabs(raw: string | null): Record<string, Tab[]> {
  const data = parsedOrNull(raw ?? "null");
  if (typeof data !== "object" || data === null) return {};
  return Object.fromEntries(
    Object.entries(data).flatMap(([key, tabs]) =>
      Array.isArray(tabs) && tabs.some(isTab) ? [[key, tabs.filter(isTab)]] : [],
    ),
  );
}

function isTab(value: unknown): value is Tab {
  if (typeof value !== "object" || value === null) return false;
  const tab = value as Partial<Record<string, unknown>>;
  if (typeof tab.id !== "string") return false;
  if (tab.kind === "file") return typeof tab.file === "string";
  if (tab.kind === "web" || tab.kind === "figure") return typeof tab.url === "string";
  return tab.kind === "view" && Object.hasOwn(VIEWS, tab.id);
}

export const tabsKey = (repo: string, chat: string): string => `${repo}|${chat}`;
