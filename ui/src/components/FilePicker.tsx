import Icon from "./Icon";

/** The `@` list: workspace paths in the palette's look. The composer's textarea owns the keys (↑↓ Enter Tab Esc);
 *  this is the listbox it points `aria-activedescendant` at. */
export default function FilePicker(p: {
  id: string;
  files: string[];
  cur: number;
  pick: (path: string) => void;
}) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: the listbox pattern on a list: the textarea's onKeyDown moves the choice
    <ul className="palette files" role="listbox" id={p.id} aria-label="Files">
      {p.files.map((f, i) => (
        // biome-ignore lint/a11y/useFocusableInteractive: options are not tab stops, the textarea's keys choose
        <li
          key={f}
          id={`${p.id}-${i}`}
          // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: an option of that listbox
          role="option"
          aria-selected={i === p.cur}
          className={i === p.cur ? "cur" : ""}
          onMouseDown={(e) => {
            e.preventDefault();
            p.pick(f);
          }}
        >
          <Icon name="file-search" />
          <b>{f}</b>
        </li>
      ))}
    </ul>
  );
}
