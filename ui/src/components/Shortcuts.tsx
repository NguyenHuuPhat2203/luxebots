import { useCallback, useEffect, useRef, useState } from "react";
import { KEYS } from "../composer";
import Icon from "./Icon";
import { useDismiss } from "../shared";

/** Whether a key press landed where text is typed (the `?` key is then a character, not a shortcut). */
const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

/** The `?` button of the status line and the sheet it opens above it; the key `?` outside an input does the same.
 *  Esc closes it and the focus goes back to the button. */
export default function Shortcuts() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    setOpen(false);
    button.current?.focus();
  }, []);
  useDismiss(open, box, close);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key !== "?" || e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
      if (box.current?.closest("[inert]")) return; // the Chat pane is away: not its key
      e.preventDefault();
      setOpen((o) => !o);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  useEffect(() => {
    if (open) sheet.current?.focus();
  }, [open]);
  return (
    <div className="pop shortcuts" ref={box}>
      <button
        type="button"
        ref={button}
        className="ghost"
        title="Keyboard shortcuts"
        aria-label="Keyboard shortcuts"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <Icon name="keyboard" />
      </button>
      {open && (
        <div
          className="pop-panel keys"
          role="dialog"
          aria-label="Keyboard shortcuts"
          tabIndex={-1}
          ref={sheet}
        >
          <dl>
            {KEYS.map(({ keys, does }) => (
              <div key={does}>
                <dt>
                  {keys.map((chord, i) => (
                    <span key={chord.join("+")} className="chord">
                      {i > 0 && <span className="sr-only">or</span>}
                      {chord.map((k) => (
                        <kbd key={k}>{k}</kbd>
                      ))}
                    </span>
                  ))}
                </dt>
                <dd>{does}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}
