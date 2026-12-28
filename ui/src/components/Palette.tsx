import type { CommandRow } from "../../../src/core/wire.ts";

/** The command palette's list: the listbox the composer's textarea points `aria-activedescendant` at (it owns the keys). */
export default function Palette(p: {
  id: string;
  hits: readonly CommandRow[];
  cur: number;
  pick: (command: string) => void;
}) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: the listbox pattern on a list: the textarea's onKeyDown moves the choice
    <ul className="palette" role="listbox" id={p.id}>
      {p.hits.map(([c, args, about], i) => (
        // biome-ignore lint/a11y/useFocusableInteractive: options are not tab stops, the textarea's keys choose
        <li
          key={c}
          id={`${p.id}-${i}`}
          // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: an option of that listbox
          role="option"
          aria-selected={i === p.cur}
          className={i === p.cur ? "cur" : ""}
          onMouseDown={(e) => {
            e.preventDefault();
            p.pick(c);
          }}
        >
          <b>{c}</b>
          <span>{args ? `${args} · ${about}` : about}</span>
        </li>
      ))}
    </ul>
  );
}
