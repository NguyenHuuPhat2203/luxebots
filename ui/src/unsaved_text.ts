export type Unsaved = { text: string; base: string };
type ReadUnsaved = () => Unsaved;

const PREFIX = "unsaved:";
const SAVE_DELAY_MS = 400;

const isUnsaved = (value: unknown): value is Unsaved => {
  if (typeof value !== "object" || value === null) return false;
  const saved = value as Partial<Record<keyof Unsaved, unknown>>;
  return typeof saved.text === "string" && typeof saved.base === "string";
};

function savedAt(key: string): Unsaved | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "");
    return isUnsaved(saved) ? saved : null;
  } catch {
    return null;
  }
}

function restored(): Map<string, Unsaved | ReadUnsaved> {
  const texts = new Map<string, Unsaved | ReadUnsaved>();
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(PREFIX)) continue;
    const saved = savedAt(key);
    if (saved) texts.set(key.slice(PREFIX.length), saved);
    else localStorage.removeItem(key);
  }
  return texts;
}

class UnsavedTexts {
  private texts: Map<string, Unsaved | ReadUnsaved> | null = null;
  private idSet: ReadonlySet<string> | null = null;
  private readonly watchers = new Set<() => void>();
  private readonly pendingWrites = new Map<string, ReturnType<typeof setTimeout>>();
  private isFlushingOnHide = false;

  readonly has = (id: string): boolean => this.loaded().has(id);

  readonly get = (id: string): Unsaved | undefined => {
    const held = this.loaded().get(id);
    if (typeof held !== "function") return held;
    const read = held();
    this.loaded().set(id, read);
    return read;
  };

  readonly put = (id: string, read: ReadUnsaved): void => {
    const texts = this.loaded();
    const isNew = !texts.has(id);
    texts.set(id, read);
    this.flushOnHide();
    clearTimeout(this.pendingWrites.get(id));
    this.pendingWrites.set(
      id,
      setTimeout(() => this.write(id), SAVE_DELAY_MS),
    );
    if (isNew) this.notifyWatchers();
  };

  readonly drop = (id: string): void => {
    if (!this.loaded().delete(id)) return;
    this.cancelWrite(id);
    localStorage.removeItem(PREFIX + id);
    this.notifyWatchers();
  };

  readonly ids = (): ReadonlySet<string> => {
    this.idSet ??= new Set(this.loaded().keys());
    return this.idSet;
  };

  readonly subscribe = (watcher: () => void): (() => boolean) => {
    this.watchers.add(watcher);
    return () => this.watchers.delete(watcher);
  };

  private loaded(): Map<string, Unsaved | ReadUnsaved> {
    this.texts ??= restored();
    return this.texts;
  }

  private cancelWrite(id: string): void {
    clearTimeout(this.pendingWrites.get(id));
    this.pendingWrites.delete(id);
  }

  private write(id: string): void {
    this.cancelWrite(id);
    try {
      localStorage.setItem(PREFIX + id, JSON.stringify(this.get(id)));
    } catch (error) {
      console.warn("unsaved text kept only while the page lives", error);
    }
  }

  private flushOnHide(): void {
    if (this.isFlushingOnHide) return;
    this.isFlushingOnHide = true;
    addEventListener("pagehide", () => {
      for (const id of [...this.pendingWrites.keys()]) this.write(id);
    });
  }

  private notifyWatchers(): void {
    this.idSet = null;
    for (const watcher of this.watchers) watcher();
  }
}

export const unsaved: UnsavedTexts = new UnsavedTexts();
