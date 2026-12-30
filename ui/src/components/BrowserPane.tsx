import {
  type ChangeEvent,
  type FocusEvent,
  type FormEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import type { Draft } from "../composer.ts";
import type { PartNote } from "../page_part_notes.ts";
import { writtenNotes } from "../page_pointing.ts";
import { address } from "../preview_address.ts";
import { type PagePointing, usePagePointing } from "../usePagePointing.ts";
import { useWebview, type Webview } from "../useWebview.ts";
import Icon from "./Icon.tsx";
import "../styles/preview.css";

const WEBVIEW_ALLOW_POPUPS = "true" as unknown as true;

type BrowserPaneProps = {
  id: string;
  url: string;
  onMoved: (moved: { url?: string; title?: string }) => void;
  onSend: (draft: Draft) => void;
};

type Address = {
  text: string;
  setText: (text: string) => void;
  refusal: string;
  submit: (event: FormEvent) => void;
  initialSrc: string;
};

type AddressRequest = {
  url: string;
  webview: () => { src: string } | null;
  onMoved: (moved: { url: string }) => void;
};

function useAddress({ url, webview, onMoved }: AddressRequest): Address {
  const [text, setText] = useState(url);
  const [refusal, setRefusal] = useState("");
  const initialSrc = useRef(url);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const parsed = address(text, location.origin, true);
    if (!parsed.ok) {
      setRefusal(parsed.why);
      return;
    }
    setRefusal("");
    setText(parsed.url);
    const view = webview();
    if (view) view.src = parsed.url;
    else initialSrc.current = parsed.url;
    onMoved({ url: parsed.url });
  };
  return { text, setText, refusal, submit, initialSrc: initialSrc.current };
}

export default function BrowserPane({ id, url, onMoved, onSend }: BrowserPaneProps): ReactNode {
  const addressBar = useAddress({ url, webview: () => webview.element.current, onMoved });
  const webview = useWebview({
    onMoved,
    onAddress: addressBar.setText,
    onPageReady: (): void => pointing.setPointing(false),
  });
  const pointing = usePagePointing(id, webview.element, onSend);
  const { isPointing, notes, stop } = pointing;
  const pane = useRef<HTMLDivElement>(null);
  const onEscapeRef = useRef(stop);
  onEscapeRef.current = stop;
  useEffect(() => {
    const element = pane.current;
    if (!element || !isPointing) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onEscapeRef.current();
    };
    element.addEventListener("keydown", onKey);
    return (): void => element.removeEventListener("keydown", onKey);
  }, [isPointing]);
  return (
    <div className="preview" ref={pane}>
      <NavigationBar url={url} addressBar={addressBar} webview={webview} pointing={pointing} />
      {addressBar.refusal !== "" && (
        <p id="pv-why" className="preview-why" role="alert">
          {addressBar.refusal}
        </p>
      )}
      {url === "" ? (
        <p className="work-none preview-none">
          Start the app and type its address above, or set <code>url</code> under{" "}
          <code>[staging]</code> in <code>.luxebots/checks.toml</code> to open it here every time.
        </p>
      ) : (
        <div className="preview-page">
          <webview
            ref={webview.attach}
            src={addressBar.initialSrc || url}
            partition="persist:browser"
            allowpopups={WEBVIEW_ALLOW_POPUPS}
          />
          {webview.loadError !== "" && (
            <p className="work-none preview-none" role="alert">
              {webview.loadError} Is the app running? Start it, then press Reload.
            </p>
          )}
        </div>
      )}
      {(isPointing || notes.length > 0) && <PointedNotes pointing={pointing} />}
    </div>
  );
}

type NavigationBarProps = {
  url: string;
  addressBar: Address;
  webview: Webview;
  pointing: PagePointing;
};

function NavigationBar({ url, addressBar, webview, pointing }: NavigationBarProps): ReactNode {
  const { text, setText, refusal, submit } = addressBar;
  const { element, canGo, loadError } = webview;
  return (
    <form className="preview-bar" onSubmit={submit}>
      <NavigationButton
        icon="chevron-left"
        name="Back"
        disabled={!canGo.back}
        onPress={(): void => element.current?.goBack()}
      />
      <NavigationButton
        icon="chevron-right"
        name="Forward"
        disabled={!canGo.forward}
        onPress={(): void => element.current?.goForward()}
      />
      <NavigationButton
        icon="rotate-ccw"
        name="Reload"
        disabled={url === ""}
        onPress={(): void => element.current?.reload()}
      />
      <input
        type="text"
        aria-label="Address"
        aria-invalid={refusal !== ""}
        aria-describedby={refusal === "" ? undefined : "pv-why"}
        placeholder="Address, for example localhost:5173"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        value={text}
        onFocus={(event: FocusEvent<HTMLInputElement>): void => event.currentTarget.select()}
        onChange={(event: ChangeEvent<HTMLInputElement>): void => setText(event.target.value)}
      />
      <button
        type="button"
        className="preview-point"
        aria-pressed={pointing.isPointing}
        disabled={url === "" || loadError !== ""}
        title="Click parts of the page and write what should change"
        onClick={(): void => (pointing.isPointing ? pointing.stop() : void pointing.point())}
      >
        <Icon name="crosshair" />
        Point
      </button>
    </form>
  );
}

type NavigationButtonProps = {
  icon: "chevron-left" | "chevron-right" | "rotate-ccw";
  name: string;
  disabled: boolean;
  onPress: () => void;
};

function NavigationButton({ icon, name, disabled, onPress }: NavigationButtonProps): ReactNode {
  return (
    <button
      type="button"
      className="icon-button"
      title={name}
      aria-label={name}
      disabled={disabled}
      onClick={onPress}
    >
      <Icon name={icon} />
    </button>
  );
}

function PointedNotes({ pointing }: { pointing: PagePointing }): ReactNode {
  const { notes, write, remove, send } = pointing;
  return (
    <div className="canvas-notes">
      {notes.length === 0 ? (
        <p>Click the part of the page you want to talk about. Esc stops.</p>
      ) : (
        <ol>
          {notes.map((note) => (
            <NoteItem
              key={note.id}
              note={note}
              onText={(text: string): void => write(note.id, text)}
              onDrop={(): void => remove(note.id)}
              onSend={send}
            />
          ))}
        </ol>
      )}
      {notes.length > 0 && (
        <div className="canvas-send">
          <button
            type="button"
            className="primary"
            disabled={writtenNotes(notes).length === 0}
            onClick={send}
          >
            Send to the agent
          </button>
        </div>
      )}
    </div>
  );
}

type NoteItemProps = {
  note: PartNote;
  onText: (text: string) => void;
  onDrop: () => void;
  onSend: () => void;
};

function NoteItem({ note, onText, onDrop, onSend }: NoteItemProps): ReactNode {
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    field.current?.focus();
  }, []);
  return (
    <li>
      <b className="canvas-pin">{note.n}</b>
      <div>
        <small title={note.selector}>{note.what}</small>
        <textarea
          ref={field}
          rows={1}
          aria-label={`Note ${note.n}, on ${note.what}`}
          placeholder="What should change here?"
          value={note.text}
          onChange={(event: ChangeEvent<HTMLTextAreaElement>): void => onText(event.target.value)}
          onKeyDown={(event: { key: string; ctrlKey: boolean; metaKey: boolean }): void => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) onSend();
          }}
        />
      </div>
      <button
        type="button"
        className="icon-button"
        title={`Delete note ${note.n}`}
        aria-label={`Delete note ${note.n}`}
        onClick={onDrop}
      >
        <Icon name="x" />
      </button>
    </li>
  );
}
