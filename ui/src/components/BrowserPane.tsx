import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { Draft, Pic } from "../compose.ts";
import { overlay } from "../overlay.ts";
import { type Part, type PartNote, partNotesText } from "../pointing.ts";
import { address, startAddress, storeKey } from "../preview.ts";
import { useStored } from "../useStored.ts";
import Icon from "./Icon.tsx";
import "../styles/preview.css";

/** The part of Electron's `<webview>` the pane uses. */
type Web = HTMLElement & {
  src: string;
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  reload(): void;
  executeJavaScript(code: string): Promise<unknown>;
  capturePage(): Promise<{ toDataURL(): string }>;
};

/** A picture of the page and the notes whose number is on it. */
type Shot = { pic: Pic; ids: string[] };
type Kept = { notes: PartNote[]; shots: Shot[] };
const NONE: Kept = { notes: [], shots: [] };
/** The notes written in each chat and not sent: kept while the page lives, for the tab picked again. */
const drafts = new Map<string, Kept>();

const PICTURES = 4; // what one message takes

/** The Browser pane of the desktop app: a browser of its own (`desktop/main.ts` fences it), so any page loads, the app that is
 *  being built first of all. **Point** lets the human click parts of the page and write a note on each; Send takes them to
 *  the agent as one message, with what each part is in the code and pictures of the page with the numbers on it. The page
 *  is built while the tab is shown: picked again, it loads where it was. */
export default function BrowserPane(p: {
  repo: string;
  declared: string | null;
  chat: string;
  onSend: (draft: Draft) => void;
}) {
  const { chat } = p;
  const own = location.origin;
  const [url, setUrl] = useStored(
    storeKey(p.repo),
    (raw) => startAddress(raw, p.declared, own, true),
    String,
  );
  const [text, setText] = useState(url);
  const [why, setWhy] = useState(""); // why the address was refused
  const [down, setDown] = useState(""); // why the page did not load
  const [can, setCan] = useState({ back: false, forward: false });
  const [pointing, setPointing] = useState(false);
  const web = useRef<Web | null>(null);
  const first = useRef(url); // later addresses go through `src` of the element, which React must not write again
  const [, redraw] = useState(0);
  const { notes } = drafts.get(chat) ?? NONE;
  const keep = useCallback((to: string, next: (now: Kept) => Kept) => {
    drafts.set(to, next(drafts.get(to) ?? NONE));
    redraw((n) => n + 1);
  }, []);

  const attach = useCallback(
    (el: HTMLElement | null) => {
      const view = el as Web | null;
      web.current = view;
      if (!view) return;
      const moved = (e: Event) => {
        const { url: to, isMainFrame = true } = e as Event & { url: string; isMainFrame?: boolean };
        if (!isMainFrame || !/^https?:/.test(to)) return;
        setUrl(to);
        setText(to);
        setCan({ back: view.canGoBack(), forward: view.canGoForward() });
      };
      view.addEventListener("did-navigate", moved);
      view.addEventListener("did-navigate-in-page", moved);
      view.addEventListener("dom-ready", () => setPointing(false)); // another page: what was put in the last one is gone
      view.addEventListener("did-start-loading", () => setDown(""));
      view.addEventListener("did-fail-load", (e) => {
        const { errorCode, errorDescription, isMainFrame, validatedURL } = e as Event & {
          errorCode: number;
          errorDescription: string;
          isMainFrame: boolean;
          validatedURL: string;
        };
        if (isMainFrame && errorCode !== -3)
          // -3: another address took its place
          setDown(`${validatedURL} did not load (${errorDescription}).`);
      });
    },
    [setUrl],
  );

  const load = (e: FormEvent) => {
    e.preventDefault();
    const a = address(text, own, true);
    if (!a.ok) return setWhy(a.why);
    setWhy("");
    setText(a.url);
    if (web.current) web.current.src = a.url;
    else first.current = a.url;
    setUrl(a.url);
  };

  /** Asks the page's own `__luxebots`; it throws when the page went away. */
  const ask = <T,>(code: string) => web.current?.executeJavaScript(code) as Promise<T>;
  const numbers = (of: readonly PartNote[]) =>
    JSON.stringify(Object.fromEntries(of.map((n) => [n.id, n.n])));
  const point = async () => {
    setPointing(true);
    try {
      await ask(`(${overlay})()`);
      for (;;) {
        const id = crypto.randomUUID();
        const part = await ask<Part | null>(`__luxebots.pick("${id}")`);
        if (!part) break;
        keep(chat, (now) => {
          const kept = now.notes.filter((n) => n.text.trim() !== ""); // one left empty makes room
          const n = Math.max(0, ...kept.map((x) => x.n)) + 1;
          return { ...now, notes: [...kept, { ...part, id, n, text: "" }] };
        });
        const ids = await ask<string[]>(
          `__luxebots.show(${numbers(drafts.get(chat)?.notes ?? [])})`,
        );
        const pic = await pictureOf(web.current);
        keep(chat, (now) => ({
          ...now, // a picture whose notes are all on the new one is not needed any more
          shots: [...now.shots.filter((s) => s.ids.some((x) => !ids.includes(x))), { pic, ids }],
        }));
      }
    } catch {
      // the page went away under the pointer: nothing to pick there
    }
    setPointing(false);
  };
  const stop = () => void ask("window.__luxebots?.stop()")?.catch(() => {});
  const change = (next: PartNote[]) => {
    keep(chat, (now) => ({ ...now, notes: next }));
    void ask(`window.__luxebots?.show(${numbers(next)})`)?.catch(() => {});
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: another chat's notes are not the ones marked on the page
  useEffect(() => stop, [chat]);

  const written = notes.filter((n) => n.text.trim() !== "");
  const send = () => {
    if (written.length === 0) return;
    const images = (drafts.get(chat) ?? NONE).shots
      .filter((s) => s.ids.some((id) => written.some((n) => n.id === id)))
      .slice(-PICTURES)
      .map((s) => s.pic);
    stop();
    keep(chat, () => NONE);
    void ask("window.__luxebots?.show({})")?.catch(() => {});
    p.onSend({ text: partNotesText(written, images.length), images });
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Esc stops the pointing from any field of the pane
    <div
      className="preview"
      onKeyDown={(e) => {
        if (e.key === "Escape" && pointing) stop();
      }}
    >
      <form className="pv-bar" onSubmit={load}>
        <Go icon="chevron-left" name="Back" off={!can.back} onGo={() => web.current?.goBack()} />
        <Go
          icon="chevron-right"
          name="Forward"
          off={!can.forward}
          onGo={() => web.current?.goForward()}
        />
        <Go icon="rotate-ccw" name="Reload" off={url === ""} onGo={() => web.current?.reload()} />
        <input
          type="text"
          aria-label="Address"
          aria-invalid={why !== ""}
          aria-describedby={why === "" ? undefined : "pv-why"}
          placeholder="Address, for example localhost:5173"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          value={text}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          type="button"
          className="pv-point"
          aria-pressed={pointing}
          disabled={url === "" || down !== ""}
          title="Click parts of the page and write what should change"
          onClick={() => (pointing ? stop() : void point())}
        >
          <Icon name="crosshair" />
          Point
        </button>
      </form>
      {why !== "" && (
        <p id="pv-why" className="pv-why" role="alert">
          {why}
        </p>
      )}
      {url === "" ? (
        <p className="work-none pv-none">
          Start the app and type its address above, or set <code>url</code> under{" "}
          <code>[staging]</code> in <code>.luxebots/checks.toml</code> to open it here every time.
        </p>
      ) : (
        <div className="pv-page">
          <webview
            ref={attach}
            src={first.current || url}
            partition="persist:browser"
            allowpopups={"true" as unknown as true} // a link to a new window opens here (React drops a bare `true`)
          />
          {down !== "" && (
            <p className="work-none pv-none" role="alert">
              {down} Is the app running? Start it, then press Reload.
            </p>
          )}
        </div>
      )}
      {(pointing || notes.length > 0) && (
        <div className="cv-notes">
          {notes.length === 0 ? (
            <p>Click the part of the page you want to talk about. Esc stops.</p>
          ) : (
            <ol>
              {notes.map((n) => (
                <Note
                  key={n.id}
                  note={n}
                  onText={(t) =>
                    keep(chat, (now) => ({
                      ...now,
                      notes: now.notes.map((x) => (x.id === n.id ? { ...x, text: t } : x)),
                    }))
                  }
                  onDrop={() => change(notes.filter((x) => x.id !== n.id))}
                  onSend={send}
                />
              ))}
            </ol>
          )}
          {notes.length > 0 && (
            <div className="cv-send">
              <button
                type="button"
                className="primary"
                disabled={written.length === 0}
                onClick={send}
              >
                Send to the agent
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Go(p: {
  icon: "chevron-left" | "chevron-right" | "rotate-ccw";
  name: string;
  off: boolean;
  onGo: () => void;
}): ReactNode {
  return (
    <button
      type="button"
      className="ib"
      title={p.name}
      aria-label={p.name}
      disabled={p.off}
      onClick={p.onGo}
    >
      <Icon name={p.icon} />
    </button>
  );
}

function Note(p: {
  note: PartNote;
  onText: (text: string) => void;
  onDrop: () => void;
  onSend: () => void;
}) {
  const { note } = p;
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    (document.activeElement as HTMLElement | null)?.blur(); // the page inside has the focus: the click was there
    field.current?.focus();
  }, []);
  return (
    <li>
      <b className="cv-pin">{note.n}</b>
      <div>
        <small title={note.selector}>{note.what}</small>
        <textarea
          ref={field}
          rows={1}
          aria-label={`Note ${note.n}, on ${note.what}`}
          placeholder="What should change here?"
          value={note.text}
          onChange={(e) => p.onText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) p.onSend();
          }}
        />
      </div>
      <button
        type="button"
        className="ib"
        title={`Delete note ${note.n}`}
        aria-label={`Delete note ${note.n}`}
        onClick={p.onDrop}
      >
        <Icon name="x" />
      </button>
    </li>
  );
}

const SIDE = 1600; // the longest side of a picture, in pixels

/** What the page shows now, as a picture for a message. */
async function pictureOf(web: Web | null): Promise<Pic> {
  if (!web) throw new Error("no page");
  const img = new Image();
  img.src = (await web.capturePage()).toDataURL();
  await img.decode();
  const k = Math.min(1, SIDE / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * k);
  c.height = Math.round(img.height * k);
  const g = c.getContext("2d");
  if (!g) throw new Error("no canvas");
  g.fillStyle = "#fff"; // a page that sets no background is read on white, as the pane shows it
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  const data = c.toDataURL("image/jpeg", 0.9);
  return { media_type: "image/jpeg", data: data.slice(data.indexOf(",") + 1), name: "page" };
}
