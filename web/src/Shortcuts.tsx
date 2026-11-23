import { useCallback, useEffect, useRef, useState } from "react";
import Icon from "./Icon";
import { useDismiss } from "./shared";

/** Every key of the chat: what the composer reads, then the page's own (Ctrl+O in `Frame.tsx`, Ctrl+\ in `App.tsx`). */
const KEYS: readonly (readonly [keys: string[], does: string])[] = [
  [["Enter"], "Send; while the agent works, queue the message"],
  [["Shift", "Enter"], "New line"],
  [["Ctrl", "Enter"], "Steer: the message goes into the running turn now"],
  [["Up", "Down"], "Earlier and later lines you sent (empty input)"],
  [["Esc"], "Close the open menu; with none open, stop the turn"],
  [["/"], "Commands"],
  [["@"], "Insert a file path"],
  [["Ctrl", "V"], "Paste an image"],
  [["Ctrl", "O"], "Open every tool block, or fold them again"],
  [["Ctrl", "\\"], "Switch between the chat and the office"],
  [["?"], "This list"],
];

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
            {KEYS.map(([keys, does]) => (
              <div key={does}>
                <dt>
                  {keys.map((k) => (
                    <kbd key={k}>{k}</kbd>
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
