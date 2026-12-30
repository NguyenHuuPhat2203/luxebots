import { type ComponentProps, type ReactNode, useState } from "react";
import { unsaved } from "../unsaved_text.ts";
import DataTable from "./DataTable.tsx";
import FileTab from "./FileTab.tsx";
import MarkdownPage from "./MarkdownPage.tsx";
import Notebook from "./Notebook.tsx";
import PdfFile, { type PdfChatPort } from "./PdfFile.tsx";
import PictureFile from "./PictureFile.tsx";

type FormProps = Pick<
  ComponentProps<typeof DataTable>,
  "chat" | "file" | "subscribe" | "onSend"
> & {
  views: ReactNode;
  openedAt: ComponentProps<typeof FileTab>["openedAt"];
  talk: PdfChatPort;
};

type Form = {
  matches: RegExp;
  textSwitchLabel: string | null;
  render: (props: FormProps) => ReactNode;
};

const form = (matches: RegExp, textSwitchLabel: string | null, render: Form["render"]): Form => ({
  matches,
  textSwitchLabel,
  render,
});

const FORMS: readonly Form[] = [
  form(/\.(csv|tsv)$/i, "Table", (props) => <DataTable {...props} />),
  form(/\.(xlsx|xlsm|parquet|db|sqlite3?)$/i, null, (props) => <DataTable {...props} />),
  form(/\.svg$/i, "Picture", (props) => <PictureFile {...props} />),
  form(/\.(png|jpe?g|gif|webp)$/i, null, (props) => <PictureFile {...props} />),
  form(/\.pdf$/i, null, (props) => <PdfFile {...props} />),
  form(/\.ipynb$/i, "Notebook", (props) => <Notebook {...props} />),
  form(/\.(md|markdown)$/i, "Page", (props) => <MarkdownPage {...props} />),
];

const textViewByTab = new Map<string, boolean>();

type ViewSwitchProps = {
  id: string;
  label: string;
  isText: boolean;
  onPick: (isText: boolean) => void;
};

function ViewSwitch({ id, label, isText, onPick }: ViewSwitchProps): ReactNode {
  return (
    <fieldset className="seg" aria-label="Show it as">
      {[false, true].map((asTextChoice: boolean) => (
        <label key={String(asTextChoice)}>
          <input
            type="radio"
            name={`form-${id}`}
            checked={isText === asTextChoice}
            onChange={() => onPick(asTextChoice)}
          />
          {asTextChoice ? "Text" : label}
        </label>
      ))}
    </fieldset>
  );
}

function useTextView(
  id: string,
  shownAt: FormProps["openedAt"],
): { isText: boolean; pick: (isText: boolean) => void } {
  const [isText, setText] = useState(
    (): boolean => textViewByTab.get(id) ?? unsaved.get(id) !== undefined,
  );
  const [seen, setSeen] = useState<FormProps["openedAt"]>(null);
  if (shownAt !== seen) {
    setSeen(shownAt);
    if (shownAt?.line !== undefined) setText(true);
  }
  const pick = (next: boolean): void => {
    textViewByTab.set(id, next);
    setText(next);
  };
  return { isText, pick };
}

type FileViewProps = Omit<ComponentProps<typeof FileTab>, "views"> & { talk: PdfChatPort };

export default function FileView(props: FileViewProps): ReactNode {
  const { id, chat, file, openedAt: shownAt, subscribe, onSend, talk } = props;
  const shownForm = FORMS.find(({ matches }: Form) => matches.test(file));
  const { isText, pick } = useTextView(id, shownAt);
  if (!shownForm) return <FileTab {...props} />;
  const { textSwitchLabel, render } = shownForm;
  const views =
    textSwitchLabel === null ? null : (
      <ViewSwitch id={id} label={textSwitchLabel} isText={isText} onPick={pick} />
    );
  if (isText && views) return <FileTab {...props} views={views} />;
  return render({ chat, file, subscribe, onSend, views, openedAt: shownAt, talk });
}
