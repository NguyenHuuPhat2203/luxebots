import { useEffect, useId, useRef, useState } from "react";
import CommandBox, { BOXES, type Box, type Waiting } from "./CommandBox";
import type { CommandRow } from "../../src/wire.ts";
import { EFFORTS, MODELS, OPENS, type Opens } from "./types";

export type Pick = { model: string; effort: string };
export const stored = (): Pick => ({
  model: localStorage.getItem("model") ?? "auto",
  effort: localStorage.getItem("effort") ?? "auto",
});

/** The table, or nothing when the server does not answer (the next `/` asks again). */
const loadCommands = (set: (rows: CommandRow[]) => void) =>
  fetch("/api/commands")
    .then((r) => (r.ok ? r.json() : []))
    .then(set, () => {});

/** The one input. Text goes to the lobby; `/commands` go to the harness; a command whose
 *  arguments are a choice opens a CommandBox instead; a bare command that has a UI (`OPENS`) opens it through
 *  `onOpen` (with the bare line, which App sends when that UI is not on offer), from Enter and from the palette alike. */
export default function Composer(p: {
  features: string[];
  waiting: Waiting[];
  onSend: (text: string, pick: Pick) => void;
  onOpen: (ui: Opens, text: string) => void;
}) {
  const [text, setText] = useState("");
  const [pick, setPick] = useState<Pick>(stored);
  const [cur, setCur] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const palette = useId();
  const [commands, setCommands] = useState<CommandRow[]>([]);
  useEffect(() => void loadCommands(setCommands), []);
  useEffect(() => {
    localStorage.setItem("model", pick.model);
    localStorage.setItem("effort", pick.effort);
  }, [pick]);
  // Palette: open while the text is a lone `/word` (no space yet); filtered by prefix.
  const word = text.startsWith("/") && !text.includes(" ") ? text : null;
  const hits = word === null ? [] : commands.filter(([c]) => c.startsWith(word));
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
  const send = () => {
    const t = text.trim();
    if (!t) return;
    if (isBox(t) || Object.hasOwn(OPENS, t)) return choose(t);
    p.onSend(t, pick);
    setText("");
  };
  return (
    <div className="composer">
      {box && (
        <CommandBox
          key={box}
          box={box}
          features={p.features}
          waiting={p.waiting}
          run={(t) => p.onSend(t, pick)}
          close={() => {
            setBox(null);
            input.current?.focus();
          }}
        />
      )}
      {hits.length > 0 && (
        // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: the listbox pattern on a list: the input's onKeyDown moves the choice
        <ul className="palette" role="listbox" id={palette}>
          {hits.map(([c, args, about], i) => (
            // biome-ignore lint/a11y/useFocusableInteractive: options are not tab stops, the input's keys choose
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
      <select
        className="role-pick"
        aria-label="Model"
        value={pick.model}
        onChange={(e) => setPick({ ...pick, model: e.target.value })}
      >
        <option value="auto">auto</option>
        {MODELS.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
      <select
        className="role-pick"
        aria-label="Effort"
        value={pick.effort}
        onChange={(e) => setPick({ ...pick, effort: e.target.value })}
      >
        {EFFORTS.map((e) => (
          <option key={e} value={e}>
            {e}
          </option>
        ))}
      </select>
      <input
        className="req"
        role="combobox"
        aria-label="Message"
        aria-autocomplete="list"
        aria-expanded={hits.length > 0}
        aria-controls={palette}
        aria-activedescendant={hits.length > 0 ? `${palette}-${cur}` : undefined}
        ref={input}
        value={text}
        placeholder="Ask the team, or type / for commands"
        onChange={(e) => {
          setText(e.target.value);
          setCur(0);
          if (e.target.value === "/" && commands.length === 0) loadCommands(setCommands);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            // The input owns its Escape: it closes the palette and never the Settings sheet, which leaves a handled key alone.
            e.preventDefault();
            if (hits.length > 0) setText("");
            return;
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
            if (e.key === "Tab" || (e.key === "Enter" && hits[cur][0] !== text)) {
              e.preventDefault();
              choose(hits[cur][0]);
              return;
            }
          }
          if (e.key === "Enter") send();
        }}
      />
      <button type="button" onClick={send}>
        Send
      </button>
    </div>
  );
}
