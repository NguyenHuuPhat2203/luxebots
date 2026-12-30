import { type ComponentProps, type ReactNode, useState } from "react";
import { unsaved } from "../unsaved_text.ts";
import DataTable from "./DataTable.tsx";
import FileTab from "./FileTab.tsx";
import MarkdownPage from "./MarkdownPage.tsx";
import Notebook from "./Notebook.tsx";
import PdfFile, { type PdfChat } from "./PdfFile.tsx";
import PictureFile from "./PictureFile.tsx";

type Shown = Pick<ComponentProps<typeof DataTable>, "chat" | "file" | "subscribe" | "onSend"> & {
  views: ReactNode;
  at: ComponentProps<typeof FileTab>["at"];
  talk: PdfChat;
};

/** The files that have a form to read, and what it is called beside their text; "": they are no text. */
const FORMS: readonly [RegExp, string, (p: Shown) => ReactNode][] = [
  [/\.(csv|tsv)$/i, "Table", (p) => <DataTable {...p} />],
  [/\.(xlsx|xlsm|parquet|db|sqlite3?)$/i, "", (p) => <DataTable {...p} />],
  [/\.svg$/i, "Picture", (p) => <PictureFile {...p} />],
  [/\.(png|jpe?g|gif|webp)$/i, "", (p) => <PictureFile {...p} />],
  [/\.pdf$/i, "", (p) => <PdfFile {...p} />],
  [/\.ipynb$/i, "Notebook", (p) => <Notebook {...p} />],
  [/\.(md|markdown)$/i, "Page", (p) => <MarkdownPage {...p} />],
];

/** The files shown as their text where they have another form, by the tab's id: kept for the tab picked again. */
const asText = new Map<string, boolean>();

/** A file in the middle column: its text in the editor (`FileTab`), or for a table, a notebook, a picture, a PDF or a Markdown
 *  file its form to read, with a switch between the two where it has both. A line that was asked for, and text not saved, are in the text. */
export default function FileView(
  p: Omit<ComponentProps<typeof FileTab>, "views"> & {
    /** the chat, for the questions asked in a PDF */
    talk: PdfChat;
  },
) {
  const { id, file, at } = p;
  const form = FORMS.find(([is]) => is.test(file));
  const [text, setText] = useState(() => asText.get(id) ?? unsaved.get(id) !== undefined);
  const [seen, setSeen] = useState<typeof at>(null);
  if (at !== seen) {
    setSeen(at);
    if (at?.line !== undefined) setText(true);
  }
  if (!form) return <FileTab {...p} />;
  const [, name, draw] = form;
  const pick = (to: boolean) => {
    asText.set(id, to);
    setText(to);
  };
  const views =
    name === "" ? null : (
      <fieldset className="seg" aria-label="Show it as">
        {[false, true].map((t) => (
          <label key={String(t)}>
            <input type="radio" name={`form-${id}`} checked={text === t} onChange={() => pick(t)} />
            {t ? "Text" : name}
          </label>
        ))}
      </fieldset>
    );
  if (text && views) return <FileTab {...p} views={views} />;
  return draw({
    chat: p.chat,
    file,
    subscribe: p.subscribe,
    onSend: p.onSend,
    views,
    at,
    talk: p.talk,
  });
}
