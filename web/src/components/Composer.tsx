import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { CommandRow } from "../../../src/core/wire.ts";
import { call } from "../api.ts";
import CommandBox, { BOXES, type Box, type Waiting } from "./CommandBox.tsx";
import {
  atWord,
  canSend,
  checkImage,
  composerKey,
  deniesOnSend,
  IMAGE_LIMITS,
  IMAGE_TYPES,
  isStop,
  isTyping,
  joinDraft,
  keepClosed,
  replaceAt,
  stepHistory,
} from "../compose.ts";
import type { Pic } from "../dock.ts";
import FilePicker from "./FilePicker.tsx";
import Icon from "./Icon.tsx";
import ModelPill from "./ModelPill.tsx";
import { type ModelPick, OPENS, type Opens } from "../types.ts";
import "../styles/composer.css";

/** An image the person attached: `data` is base64 without the `data:` prefix. */
export type Shot = {
  media_type: (typeof IMAGE_TYPES)[number];
  data: string;
  name: string;
};
export type Draft = { text: string; images: Shot[] };

/** The table, or nothing when the server does not answer (the next `/` asks again). */
const loadCommands = async (set: (rows: CommandRow[]) => void) => {
  const r = await call<CommandRow[]>("/api/commands");
  if (r.ok) set(r.body);
};

const readShot = (f: File) =>
  new Promise<Shot>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () =>
      resolve({
        media_type: f.type as Shot["media_type"],
        data: String(r.result).replace(/^data:[^,]*,/, ""),
        name: f.name,
      });
    r.onerror = () => reject(r.error);
    r.readAsDataURL(f);
  });

/** The one input. Text goes to the lobby; `/commands` go to the harness; a command whose
 *  arguments are a choice opens a CommandBox instead; a bare command that has a UI (`OPENS`) opens it through
 *  `onOpen` (with the bare line, which App sends when that UI is not on offer), from Enter and from the palette alike.
 *  `@` opens the workspace's files; images come in by paste, drop or `+`. While the agent works Enter steers and
 *  Ctrl+Enter or Ctrl+Q queues a follow-up; Alt+Up or Shift+Up takes the last queued message back. While a tool call
 *  waits (`slip`) an empty input approves with Ctrl+Enter and denies with Esc, and Enter sends the text as a deny;
 *  `composerKey` decides what each key does. */
export default function Composer(p: {
  features: string[];
  waiting: Waiting[];
  pick: ModelPick;
  onPick: (pick: ModelPick) => void;
  turnRuns: boolean; // the open chat's turn runs: Stop shows, Enter steers (App decides)
  history: readonly string[]; // this chat's sent lines, oldest first (Up/Down in an empty input)
  refill: { text: string; images: readonly Pic[]; n: number } | null; // App puts messages back (Edit, Esc, Alt+Up) before the typed text; a new `n` each time
  queued: boolean; // a queued message can be taken back (Alt+Up)
  slip: { tool: string; since: number } | null; // a tool call waits in this chat, and since when (ms, `Date.now()`)
  onSend: (d: Draft) => void; // Enter (Ctrl/Cmd+Enter when no turn runs); `/` lines too, always with images []
  onFollowUp: (d: Draft) => void; // Ctrl/Cmd+Enter or Ctrl+Q while a turn runs: after the turn
  onDequeue: () => void; // Alt+Up or Shift+Up
  onApprove: (approved: boolean) => void; // the waiting tool call: Ctrl+Enter, Esc
  onStop: () => void; // Esc (nothing open) or the Stop button, while a turn runs
  onOpen: (ui: Opens, text: string) => void;
  onTyping: (typing: boolean) => void; // there is text or an image in the input
}) {
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [cur, setCur] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const [images, setImages] = useState<Shot[]>([]);
  const [note, setNote] = useState("");
  const [over, setOver] = useState(false);
  const [files, setFiles] = useState<string[]>([]);
  const [fcur, setFcur] = useState(0);
  const [closedAt, setClosedAt] = useState<number | null>(null); // the `@` whose list Esc closed
  const [walk, setWalk] = useState<number | null>(null); // where Up/Down stands in `history`, null when not browsing
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const held = useRef(0); // images attached plus those being read: what the limit counts
  const place = useRef<number | null>(null); // the caret to set once `text` has rendered
  const palette = useId();
  const filesId = useId();
  const [commands, setCommands] = useState<CommandRow[]>([]);
  useEffect(() => void loadCommands(setCommands), []);
  const { onTyping, refill } = p;
  useEffect(() => onTyping(isTyping(text, images.length)), [text, images.length, onTyping]);
  useEffect(() => {
    if (!refill) return;
    const el = input.current;
    const next = joinDraft(refill.text, el?.value ?? "");
    setText(next);
    setWalk(null);
    if (refill.images.length > 0) {
      held.current += refill.images.length;
      setImages((cur) => [...cur, ...(refill.images as Shot[])]); // they were attached here
    }
    if (el && el.value === next) {
      // Same text: no render follows, so the caret moves here.
      el.setSelectionRange(next.length, next.length);
      setCaret(next.length);
    } else place.current = next.length;
    el?.focus();
  }, [refill]);
  // Grow with the text up to the CSS max-height, then scroll; put the caret where a pick or refill asked. The height is
  // fitted again when the box changes width (the Chat pane moves, or is first laid out), as the text wraps differently.
  const fit = () => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  };
  const fitNow = useRef(fit);
  fitNow.current = fit;
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    let width = el.clientWidth;
    const watch = new ResizeObserver(() => {
      if (el.clientWidth === width) return; // its own height change is not a reason to fit again
      width = el.clientWidth;
      fitNow.current();
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `text` is what changes the height
  useLayoutEffect(() => {
    fit();
    if (place.current !== null) {
      setCaret(place.current);
      input.current?.setSelectionRange(place.current, place.current);
      place.current = null;
    }
  }, [text]);

  // Palette: open while the text is a lone `/word` (no space yet); filtered by prefix.
  const word = text.startsWith("/") && !/\s/.test(text) ? text : null;
  const hits = word === null ? [] : commands.filter(([c]) => c.startsWith(word));
  const at = word === null ? atWord(text, caret) : null;
  const query = at?.query;
  useEffect(() => {
    if (query === undefined) return setFiles([]);
    let stale = false;
    const t = setTimeout(async () => {
      const r = await call<string[]>(`/api/files?q=${encodeURIComponent(query)}`);
      if (stale) return;
      setFiles(r.ok ? r.body : []);
      setFcur(0);
    }, 120);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [query]);
  const atStart = at?.start ?? null;
  useEffect(() => setClosedAt((c) => keepClosed(c, atStart)), [atStart]);
  const fileHits = at !== null && at.start !== closedAt ? files : [];
  const isBox = (c: string): c is Box => (BOXES as readonly string[]).includes(c);
  const choose = (c: string) => {
    setCur(0);
    if (Object.hasOwn(OPENS, c)) {
      p.onOpen(OPENS[c], c);
      setText("");
    } else if (isBox(c)) {
      setBox(c);
      setText("");
    } else setText(c);
  };
  const chooseFile = (path: string) => {
    if (!at) return;
    const r = replaceAt(text, at, path);
    setText(r.text);
    place.current = r.caret;
    input.current?.focus();
  };
  const send = (followUp: boolean) => {
    const t = text.trim();
    if (!canSend(t, images.length)) return;
    if (isBox(t) || Object.hasOwn(OPENS, t)) return choose(t);
    const slash = t.startsWith("/");
    const d = { text: t, images: slash ? [] : images };
    if (followUp && p.turnRuns && !slash) p.onFollowUp(d);
    else p.onSend(d);
    setText("");
    setWalk(null);
    setNote("");
    setClosedAt(null);
    if (!slash) {
      held.current -= images.length; // images still being read stay counted
      setImages([]);
    }
  };
  const add = async (list: File[]) => {
    let err = "";
    const ok: File[] = [];
    for (const f of list) {
      const why = checkImage(f, held.current + ok.length);
      if (why) err = why;
      else ok.push(f);
    }
    setNote(err);
    held.current += ok.length; // reserved now, so a second add before these are read counts them
    try {
      const shots = await Promise.all(ok.map(readShot));
      setImages((cur) => [...cur, ...shots]);
    } catch {
      held.current -= ok.length;
      setNote("An image could not be read.");
    }
  };
  const imagesOf = (l: FileList | null) =>
    Array.from(l ?? []).filter((f) => f.type.startsWith("image/"));
  const stop = isStop(!!p.turnRuns, text, images.length);
  const denying = !!p.slip && deniesOnSend(text, images.length);
  const keyState = () => ({
    turnRuns: p.turnRuns,
    empty: text.trim() === "" && images.length === 0,
    queued: p.queued,
    walking: text === "" || walk !== null,
    slipFor: p.slip ? Date.now() - p.slip.since : null,
  });
  const keys = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // A popover's Escape (useDismiss) already handled this key: it closed that and nothing else.
    if (e.key === "Escape") {
      // The input owns its Escape: it closes the picker or palette, else denies the waiting call or stops the turn, and never the Settings sheet,
      // which leaves a handled key alone. It is handled during IME composition too (which only ends the composition).
      const handled = e.defaultPrevented || e.nativeEvent.isComposing;
      e.preventDefault();
      if (handled) return;
      if (fileHits.length > 0 && at) setClosedAt(at.start);
      else if (hits.length > 0) setText("");
      else {
        const act = composerKey(e, keyState());
        if (act === "deny") p.onApprove(false);
        else if (act === "stop") p.onStop();
      }
      return;
    }
    if (e.defaultPrevented || e.nativeEvent.isComposing) return;
    const list = fileHits.length > 0 ? fileHits : null;
    if (list) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setFcur((fcur + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length);
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        chooseFile(list[fcur]);
        return;
      }
    }
    if (hits.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setCur((cur + 1) % hits.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setCur((cur + hits.length - 1) % hits.length);
        return;
      }
      if (e.key === "Tab" && Object.hasOwn(OPENS, hits[cur][0])) {
        e.preventDefault();
        setText(`${hits[cur][0]} `);
        return;
      } // Tab: type arguments; Enter opens the UI
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && hits[cur][0] !== text)) {
        e.preventDefault();
        choose(hits[cur][0]);
        return;
      }
    }
    const act = composerKey(e, keyState());
    if (act === null) return;
    e.preventDefault();
    if (act === "send") send(false);
    else if (act === "followUp") send(true);
    else if (act === "dequeue") p.onDequeue();
    else if (act === "approve") p.onApprove(true);
    else if (act === "history") {
      const s = stepHistory(p.history, walk ?? p.history.length, e.key === "ArrowUp" ? -1 : 1);
      if (!s) return;
      setText(s.text);
      setWalk(s.at === p.history.length ? null : s.at);
      place.current = s.text.length;
    }
  };
  return (
    <div className="composer-wrap">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a drop target; the `+` button is the keyboard way in */}
      <div
        className={over ? "composer over" : "composer"}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false);
        }}
        onDrop={(e) => {
          setOver(false);
          const dropped = imagesOf(e.dataTransfer.files);
          if (dropped.length === 0) return;
          e.preventDefault();
          void add(dropped);
        }}
      >
        {box && (
          <CommandBox
            key={box}
            box={box}
            features={p.features}
            waiting={p.waiting}
            run={(t) => p.onSend({ text: t, images: [] })}
            close={() => {
              setBox(null);
              input.current?.focus();
            }}
          />
        )}
        {hits.length > 0 && (
          // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: the listbox pattern on a list: the textarea's onKeyDown moves the choice
          <ul className="palette" role="listbox" id={palette}>
            {hits.map(([c, args, about], i) => (
              // biome-ignore lint/a11y/useFocusableInteractive: options are not tab stops, the textarea's keys choose
              <li
                key={c}
                id={`${palette}-${i}`}
                // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: an option of that listbox
                role="option"
                aria-selected={i === cur}
                className={i === cur ? "cur" : ""}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(c);
                }}
              >
                <b>{c}</b>
                <span>{args ? `${args} · ${about}` : about}</span>
              </li>
            ))}
          </ul>
        )}
        {fileHits.length > 0 && (
          <FilePicker id={filesId} files={fileHits} cur={fcur} pick={chooseFile} />
        )}
        {images.length > 0 && (
          <ul className="thumbs">
            {images.map((s, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the same image may be attached twice, and the list only ever drops one
              <li key={`${s.name}-${i}`}>
                <img src={`data:${s.media_type};base64,${s.data}`} alt={s.name} />
                <button
                  type="button"
                  aria-label={`Remove ${s.name}`}
                  onClick={() => {
                    held.current -= 1;
                    setImages(images.filter((_, j) => j !== i));
                  }}
                >
                  <Icon name="x" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <textarea
          className="req"
          rows={1}
          role="combobox"
          aria-label="Message"
          aria-autocomplete="list"
          aria-expanded={hits.length > 0 || fileHits.length > 0}
          aria-controls={fileHits.length > 0 ? filesId : palette}
          aria-activedescendant={
            fileHits.length > 0
              ? `${filesId}-${fcur}`
              : hits.length > 0
                ? `${palette}-${cur}`
                : undefined
          }
          ref={input}
          value={text}
          placeholder={
            p.slip
              ? "A tool call waits: Ctrl+Enter approves, Esc denies, or type to deny it"
              : "Ask the team, @ for files, / for commands"
          }
          onChange={(e) => {
            setText(e.target.value);
            setCaret(e.target.selectionStart);
            setCur(0);
            setWalk(null);
            if (e.target.value === "/" && commands.length === 0) loadCommands(setCommands);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={keys}
          onPaste={(e) => {
            const pasted = imagesOf(e.clipboardData.files);
            if (pasted.length === 0) return;
            e.preventDefault();
            void add(pasted);
          }}
        />
        <div className="bar">
          <input
            ref={picker}
            type="file"
            hidden
            multiple
            accept={IMAGE_TYPES.join(",")}
            onChange={(e) => {
              void add(imagesOf(e.target.files));
              e.target.value = "";
            }}
          />
          <button
            type="button"
            className="ghost tool"
            aria-label="Attach images"
            title={IMAGE_LIMITS}
            onClick={() => picker.current?.click()}
          >
            <Icon name="plus" />
          </button>
          <ModelPill pick={p.pick} onPick={p.onPick} />
          <button
            type="button"
            className={stop ? "round stop" : "round"}
            aria-label={stop ? "Stop" : denying ? "Deny and send message" : "Send"}
            title={denying ? "Deny and send message (Enter)" : undefined}
            disabled={!stop && !canSend(text, images.length)}
            onClick={() => (stop ? p.onStop() : send(false))}
          >
            <Icon name={stop ? "square" : "arrow-up"} />
          </button>
        </div>
      </div>
      {(note || images.length > 0) && (
        <p className="note" role={note ? "alert" : undefined}>
          {note || IMAGE_LIMITS}
        </p>
      )}
      {p.slip && (
        <p className="note">
          {denying
            ? "Enter: Deny and send message"
            : `Waiting for your approval of ${p.slip.tool}: Ctrl+Enter approves, Esc denies`}
        </p>
      )}
    </div>
  );
}
