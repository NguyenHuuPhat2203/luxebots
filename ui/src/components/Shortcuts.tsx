import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { KEYS } from "../composer.ts";
import { useDismiss } from "../shared.tsx";
import Icon from "./Icon.tsx";

const TEXT_FIELD_TAGS: RegExp = /^(INPUT|TEXTAREA|SELECT)$/;

function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || TEXT_FIELD_TAGS.test(target.tagName))
  );
}

function isShortcutsKey(event: KeyboardEvent): boolean {
  const hasModifier = event.ctrlKey || event.metaKey || event.altKey;
  return event.key === "?" && !hasModifier && !isTypingTarget(event.target);
}

export default function Shortcuts(): ReactNode {
  const [isOpen, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const close = useCallback((): void => {
    setOpen(false);
    button.current?.focus();
  }, []);
  useDismiss(isOpen, box, close);
  useEffect(() => {
    const toggleOnKey = (event: KeyboardEvent): void => {
      if (!isShortcutsKey(event)) return;
      const isPaneAway = box.current?.closest("[inert]");
      if (isPaneAway) return;
      event.preventDefault();
      setOpen((wasOpen) => !wasOpen);
    };
    window.addEventListener("keydown", toggleOnKey);
    return (): void => window.removeEventListener("keydown", toggleOnKey);
  }, []);
  useEffect(() => {
    if (isOpen) sheet.current?.focus();
  }, [isOpen]);
  return (
    <div className="popover shortcuts" ref={box}>
      <button
        type="button"
        ref={button}
        className="ghost"
        title="Keyboard shortcuts"
        aria-label="Keyboard shortcuts"
        aria-expanded={isOpen}
        onClick={(): void => (isOpen ? close() : setOpen(true))}
      >
        <Icon name="keyboard" />
      </button>
      {isOpen && (
        <div
          className="popover-panel keys"
          role="dialog"
          aria-label="Keyboard shortcuts"
          tabIndex={-1}
          ref={sheet}
        >
          <KeyList />
        </div>
      )}
    </div>
  );
}

function KeyList(): ReactNode {
  return (
    <dl>
      {KEYS.map(
        ({ keys: chords, does }): ReactNode => (
          <div key={does}>
            <dt>
              {chords.map(
                (chord, i): ReactNode => (
                  <span key={chord.join("+")} className="chord">
                    {i > 0 && <span className="screen-reader-only">or</span>}
                    {chord.map(
                      (cap): ReactNode => (
                        <kbd key={cap}>{cap}</kbd>
                      ),
                    )}
                  </span>
                ),
              )}
            </dt>
            <dd>{does}</dd>
          </div>
        ),
      )}
    </dl>
  );
}
