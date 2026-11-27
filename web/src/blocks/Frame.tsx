import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { type BlockState, pathParts, relPath } from "../blocks.ts";
import "../styles/blocks.css";

/** The one clock the spinners and the running times share: it ticks every 100 ms and only while something runs. */
let tick = 0;
let timer: number | undefined;
const watchers = new Set<() => void>();
function watch(f: () => void) {
  watchers.add(f);
  timer ??= window.setInterval(() => {
    tick++;
    for (const w of watchers) w();
  }, 100);
  return () => {
    watchers.delete(f);
    if (watchers.size === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}
const noWatch = () => () => {};
/** A number that changes every 100 ms while `active`; the caller reads `Date.now()` for its own time. */
export const useClock = (active: boolean): number =>
  useSyncExternalStore(
    active ? watch : noWatch,
    () => (active ? tick : 0),
    () => 0,
  );

const SPIN = ["[|]", "[/]", "[-]", "[\\]"];
const MARK: Record<BlockState | "info", { text: string; label: string }> = {
  done: { text: "[+]", label: "done" },
  failed: { text: "[-]", label: "failed" },
  warning: { text: "[!]", label: "warning" },
  info: { text: "[i]", label: "info" },
  pending: { text: "[ ]", label: "pending" },
  stopped: { text: "[#]", label: "stopped" },
  running: { text: "[~]", label: "running" },
};
const still = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A state's mark (`[+]`, `[-]`, a spinner while running…); `sym` stands for `[+]` once the call is done (`$`, `~`, `+f`). */
export function Glyph({ state, sym }: { state: BlockState | "info"; sym?: string }) {
  const spin = state === "running" && !still();
  const t = useClock(spin);
  const m = MARK[state];
  const text = state === "done" && sym ? sym : spin ? SPIN[t % SPIN.length] : m.text;
  return (
    <span
      className={sym && state === "done" ? "gl sym" : `gl ${state}`}
      role="img"
      aria-label={m.label}
    >
      {text}
    </span>
  );
}

/** A bar of a frame: `+--- label ------+`; the dashes run to the edge and are cut there. */
export function Bar({ children, dim }: { children?: ReactNode; dim?: boolean }) {
  return (
    <div className="blk-bar">
      <span aria-hidden>{children ? "+--- " : "+"}</span>
      {children ? (
        <span className={dim ? "blk-bar-label blk-bar-meta" : "blk-bar-label"}>{children}</span>
      ) : null}
      <span className="blk-bar-fill" aria-hidden>
        {"-".repeat(400)}
      </span>
      <span aria-hidden>+</span>
    </div>
  );
}

/** The sides of a frame around what is between two bars. */
export const Body = ({ children }: { children: ReactNode }) => (
  <div className="blk-body">{children}</div>
);

/** A tool block's frame: a top bar (`state`'s mark, or `sym` once done, and `head`), the body (`Body`s, and `Bar`s that
 *  name a section), a bottom bar that carries `foot`. The border takes the state's colour. */
export function Frame(p: {
  state: BlockState;
  sym?: string;
  head: ReactNode;
  foot?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={`blk st-${p.state}`}>
      <Bar>
        <Glyph state={p.state} sym={p.sym} /> {p.head}
      </Bar>
      {p.children}
      <Bar dim>{p.foot}</Bar>
    </div>
  );
}

/** A block without a frame: a status line (`head`, with its mark) and a tree under it. */
export function Plain(p: {
  state: BlockState;
  sym?: string;
  head: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={`blk plain st-${p.state}`}>
      <div className="plain-head">
        <Glyph state={p.state} sym={p.sym} /> {p.head}
      </div>
      {p.children}
    </div>
  );
}

/** The `|- `, `'- ` and `|  ` leads of a tree row, then its text. */
export function TreeLine(p: { lead: string; children: ReactNode; dim?: boolean }) {
  return (
    <div className={p.dim ? "tree blk-dim" : "tree"}>
      <span className="lead" aria-hidden>
        {p.lead}
      </span>
      <span className="tree-text">{p.children}</span>
    </div>
  );
}

/** The cut mark of a body: a button that opens this block alone (Ctrl+O opens them all). */
export function More({ text, onOpen }: { text: string; onOpen: () => void }) {
  return (
    <button type="button" className="more" onClick={onOpen}>
      {text} [Ctrl+O: Expand]
    </button>
  );
}

type ExpandApi = {
  all: boolean;
  isOpen: (key: string) => boolean;
  open: (...keys: string[]) => void;
  toggleAll: () => void;
};
const Expand = createContext<ExpandApi>({
  all: false,
  isOpen: () => false,
  open: () => {},
  toggleAll: () => {},
});
export const useExpandApi = () => useContext(Expand);

const Repo = createContext("");
/** The open repo's root, for every block under it: a path inside it is shown from the root (`useRel`, `Path`). */
export const RepoRoot = Repo.Provider;
export const useRepoRoot = () => useContext(Repo);
/** A path (or a tool line's target) from the open repo's root; one outside it, or no path at all, as it is. */
export const useRel = () => {
  const root = useRepoRoot();
  return useCallback((path: string) => relPath(path, root), [root]);
};

/** A file path as the blocks show it: the folder dim, the name in the main colour. */
export function Path({ path }: { path: string }) {
  const { dir, name } = pathParts(useRel()(path));
  return (
    <>
      <span className="blk-dim">{dir}</span>
      <span className="fg">{name}</span>
    </>
  );
}

/** Whether the block `key` shows in full (Ctrl+O opened every block, or this one on its own), and how to open it. */
export function useExpand(key: string): { open: boolean; expand: () => void } {
  const x = useContext(Expand);
  const open = x.isOpen(key);
  const expand = useCallback(() => x.open(key), [x, key]);
  return { open, expand };
}

/** Ctrl+O opens every block of the transcript under it, or folds them again; the browser's own Ctrl+O (open a file) is
 *  taken, in the composer too. It answers only while `on` (the transcript is on screen: it is kept mounted while its pane
 *  is hidden, and then the key is not its). */
export function ExpandProvider({ children, on = true }: { children: ReactNode; on?: boolean }) {
  const [all, setAll] = useState(false);
  const [some, setSome] = useState<ReadonlySet<string>>(new Set());
  const toggleAll = useCallback(() => {
    setAll((a) => !a);
    setSome(new Set());
  }, []);
  useEffect(() => {
    if (!on) return;
    const key = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        toggleAll();
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [toggleAll, on]);
  const api = useMemo<ExpandApi>(
    () => ({
      all,
      isOpen: (k) => all || some.has(k),
      open: (...keys) => setSome((s) => new Set([...s, ...keys])),
      toggleAll,
    }),
    [all, some, toggleAll],
  );
  return <Expand.Provider value={api}>{children}</Expand.Provider>;
}

/** Plain rows of text, one a line; `cls` colours them (`err`, `out`). */
export function Lines({ lines, cls = "ln" }: { lines: readonly string[]; cls?: string }) {
  return (
    <>
      {lines.map((l, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: lines repeat; their place is their identity
        <div key={i} className={cls}>
          {l || " "}
        </div>
      ))}
    </>
  );
}

/** What a failed call said: its first `max` lines in the danger colour, then the cut mark. */
export function Err({
  id,
  text,
  max = 8,
  indent,
}: {
  id: string;
  text: string;
  max?: number;
  indent?: boolean;
}) {
  const { open, expand } = useExpand(id);
  const all = text.split(/\r?\n/).filter((l, i, a) => l || i < a.length - 1);
  const shown = open ? all : all.slice(0, max);
  return (
    <div className={indent ? "err indent" : "err"}>
      <Lines lines={shown} cls="ln err" />
      {shown.length < all.length && (
        <More text={`… ${all.length - shown.length} more lines`} onOpen={expand} />
      )}
    </div>
  );
}

/** Parts of a bar or a line joined by ` - `. */
export const dash = (parts: readonly ReactNode[]) =>
  parts.map((p, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the parts are fixed in number and order
    <span key={i}>
      {i > 0 && " - "}
      {p}
    </span>
  ));
