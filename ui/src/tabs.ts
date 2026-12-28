// The tabs of the middle column: the chat's own, then the files and web pages open beside it. Pure, no React and no DOM, so
// node checks it (tests/ui/tabs.test.ts).

/** A file, or a web page. `loose`: the file is only being looked at, so the next one takes its tab. */
export type Tab =
  | { kind: "file"; id: string; file: string; loose?: boolean }
  | { kind: "web"; id: string; url: string; title?: string };

/** The id of the chat's own tab, which is always there, first. */
export const CHAT = "chat";

export const fileTab = (file: string) => `file:${file}`;

/** `file` open; `loose`: in the tab of the last one that was only looked at. One that is open already stays where it is. */
export function openFile(tabs: readonly Tab[], file: string, loose: boolean): Tab[] {
  const id = fileTab(file);
  if (tabs.some((t) => t.id === id)) return loose ? [...tabs] : keep(tabs, id);
  const fresh: Tab = { kind: "file", id, file, ...(loose ? { loose } : {}) };
  const at = loose ? tabs.findIndex((t) => t.kind === "file" && t.loose) : -1;
  return at < 0 ? [...tabs, fresh] : tabs.with(at, fresh);
}

/** The tab `id` is there to stay: its file was changed, or asked for twice. */
export const keep = (tabs: readonly Tab[], id: string): Tab[] =>
  tabs.map((t) => (t.id === id && t.kind === "file" && t.loose ? { ...t, loose: false } : t));

/** The page of the tab `id` went somewhere, or said its title. */
export const moved = (
  tabs: readonly Tab[],
  id: string,
  to: { url?: string; title?: string },
): Tab[] => tabs.map((t) => (t.id === id && t.kind === "web" ? { ...t, ...to } : t));

/** The tab shown once `id` is closed: the one after it, else the one before it, else the chat. */
export function after(tabs: readonly Tab[], id: string): string {
  const at = tabs.findIndex((t) => t.id === id);
  return (tabs[at + 1] ?? tabs[at - 1])?.id ?? CHAT;
}

const base = (file: string) => file.slice(file.lastIndexOf("/") + 1);

/** What each tab is called: a file by its name, with its folder when another open file has the same one; a page by its title,
 *  else where it is. */
export function names(tabs: readonly Tab[]): { name: string; folder: string }[] {
  const files = tabs.flatMap((t) => (t.kind === "file" ? [base(t.file)] : []));
  return tabs.map((t) => {
    if (t.kind === "web")
      return { name: t.title || URL.parse(t.url)?.host || "New page", folder: "" };
    const name = base(t.file);
    const twin = files.indexOf(name) !== files.lastIndexOf(name);
    return { name, folder: twin ? t.file.slice(0, -name.length - 1) || "." : "" };
  });
}

/** The open tabs of every chat as they were saved, by `tabsKey`; what is not one is left out. */
export function readTabs(raw: string | null): Record<string, Tab[]> {
  let data: unknown = null;
  try {
    data = JSON.parse(raw ?? "null");
  } catch {}
  if (typeof data !== "object" || data === null) return {};
  return Object.fromEntries(
    Object.entries(data).flatMap(([key, tabs]) =>
      Array.isArray(tabs) && tabs.some(isTab) ? [[key, tabs.filter(isTab)]] : [],
    ),
  );
}

function isTab(x: unknown): x is Tab {
  const t = x as Partial<Record<string, unknown>> | null;
  if (typeof t !== "object" || t === null || typeof t.id !== "string") return false;
  return t.kind === "file"
    ? typeof t.file === "string"
    : t.kind === "web" && typeof t.url === "string";
}

/** Whose tabs they are: a chat's, in its project. */
export const tabsKey = (repo: string, chat: string) => `${repo}|${chat}`;
