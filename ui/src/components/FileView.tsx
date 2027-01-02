import { type ComponentProps, type ReactNode, useState } from "react";
import { unsaved } from "../unsaved_text.ts";
import {
  DataTable,
  FileTab,
  MarkdownPage,
  Notebook,
  PdfFile,
  PictureFile,
} from "./deferred_views.ts";
import Icon, { type IconName } from "./Icon.tsx";
import Later from "./Later.tsx";
import type { PdfChatPort } from "./PdfFile.tsx";

type FormProps = Pick<
  ComponentProps<typeof import("./DataTable.tsx").default>,
  "chat" | "file" | "subscribe" | "onSend"
> & {
  views: ReactNode;
  openedAt: ComponentProps<typeof import("./FileTab.tsx").default>["openedAt"];
  talk: PdfChatPort;
};

type ViewChoice = { label: string; icon: IconName };

const TEXT_CHOICE: ViewChoice = { label: "Text", icon: "type" };

type Form = {
  matches: RegExp;
  textSwitch: ViewChoice | null;
  render: (props: FormProps) => ReactNode;
};

const form = (matches: RegExp, textSwitch: ViewChoice | null, render: Form["render"]): Form => ({
  matches,
  textSwitch,
  render,
});

const FORMS: readonly Form[] = [
  form(/\.(csv|tsv)$/i, { label: "Table", icon: "table" }, (props) => <DataTable {...props} />),
  form(/\.(xlsx|xlsm|parquet|db|sqlite3?)$/i, null, (props) => <DataTable {...props} />),
  form(/\.svg$/i, { label: "Picture", icon: "image" }, (props) => <PictureFile {...props} />),
  form(/\.(png|jpe?g|gif|webp)$/i, null, (props) => <PictureFile {...props} />),
  form(/\.pdf$/i, null, (props) => <PdfFile {...props} />),
  form(/\.ipynb$/i, { label: "Notebook", icon: "notebook" }, (props) => <Notebook {...props} />),
  form(/\.(md|markdown)$/i, { label: "Page", icon: "book-open" }, (props) => (
    <MarkdownPage {...props} />
  )),
];

const textViewByTab = new Map<string, boolean>();

type ViewSwitchProps = {
  id: string;
  shown: ViewChoice;
  isText: boolean;
  onPick: (isText: boolean) => void;
};

function ViewSwitch({ id, shown, isText, onPick }: ViewSwitchProps): ReactNode {
  return (
    <fieldset className="segmented" aria-label="Show it as">
      {[false, true].map((asTextChoice: boolean) => (
        <label key={String(asTextChoice)}>
          <input
            type="radio"
            name={`form-${id}`}
            checked={isText === asTextChoice}
            onChange={() => onPick(asTextChoice)}
          />
          <Icon name={(asTextChoice ? TEXT_CHOICE : shown).icon} />
          {(asTextChoice ? TEXT_CHOICE : shown).label}
        </label>
      ))}
    </fieldset>
  );
}

function useTextView(
  id: string,
  shownAt: FormProps["openedAt"],
): { isText: boolean; pick: (isText: boolean) => void } {
  const [isText, setText] = useState((): boolean => textViewByTab.get(id) ?? unsaved.has(id));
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

type FileViewProps = Omit<ComponentProps<typeof import("./FileTab.tsx").default>, "views"> & {
  talk: PdfChatPort;
};

export default function FileView(props: FileViewProps): ReactNode {
  const { id, chat, file, openedAt: shownAt, subscribe, onSend, talk } = props;
  const shownForm = FORMS.find(({ matches }: Form) => matches.test(file));
  const { isText, pick } = useTextView(id, shownAt);
  const asText = (switcher?: ReactNode): ReactNode => (
    <Later box="file-tab">
      <FileTab {...props} views={switcher} />
    </Later>
  );
  if (!shownForm) return asText();
  const { textSwitch, render } = shownForm;
  const views =
    textSwitch === null ? null : (
      <ViewSwitch id={id} shown={textSwitch} isText={isText} onPick={pick} />
    );
  if (isText && views) return asText(views);
  return (
    <Later box="file-tab">
      {render({ chat, file, subscribe, onSend, views, openedAt: shownAt, talk })}
    </Later>
  );
}
