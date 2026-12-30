// What was typed into the open files and not saved. It is kept in localStorage too, so neither a reload nor Quit loses it.

/** A file's text as typed, and the hash of the text it was made from. */
export type Unsaved = { text: string; base: string };

const PREFIX = "unsaved:";
const SAVE_DELAY_MS = 400; // ms after the last letter

const typed = new Map<string, Unsaved>();
for (const key of Object.keys(localStorage)) {
  if (!key.startsWith(PREFIX)) continue;
  try {
    typed.set(key.slice(PREFIX.length), JSON.parse(localStorage.getItem(key) ?? ""));
  } catch {
    localStorage.removeItem(key);
  }
}

let ids: ReadonlySet<string> = new Set(typed.keys());
const watchers = new Set<() => void>();
const late = new Map<string, ReturnType<typeof setTimeout>>();

function write(id: string) {
  clearTimeout(late.get(id));
  late.delete(id);
  try {
    localStorage.setItem(PREFIX + id, JSON.stringify(typed.get(id)));
  } catch {
    // no room left there: it is still kept while the page lives
  }
}
addEventListener("pagehide", () => {
  for (const id of [...late.keys()]) write(id);
});

function notifyWatchers() {
  ids = new Set(typed.keys());
  for (const f of watchers) f();
}

export const unsaved = {
  get: (id: string) => typed.get(id),
  put(id: string, now: Unsaved) {
    const fresh = !typed.has(id);
    typed.set(id, now);
    clearTimeout(late.get(id));
    late.set(
      id,
      setTimeout(() => write(id), SAVE_DELAY_MS),
    );
    if (fresh) notifyWatchers();
  },
  drop(id: string) {
    if (!typed.delete(id)) return;
    clearTimeout(late.get(id));
    late.delete(id);
    localStorage.removeItem(PREFIX + id);
    notifyWatchers();
  },
  /** the files that have some; a new set only when that changes */
  ids: () => ids,
  subscribe(f: () => void) {
    watchers.add(f);
    return () => watchers.delete(f);
  },
};
