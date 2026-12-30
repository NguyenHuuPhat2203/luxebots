import { type ReactNode, useEffect, useRef, useState } from "react";
import type { FigureVersion } from "../../../src/core/wire.ts";
import { type FigureNote, type Look, type Stack, WHOLE } from "../canvas_view.ts";
import type { Intent } from "../ask_text.ts";
import type { Draft } from "../composer.ts";
import { hintFor } from "../figure_parts.ts";
import { type FigureContent, useFigureContent } from "../useFigureContent.ts";
import { type FigureNotes, useFigureNotes } from "../useFigureNotes.ts";
import { type FigureSend, useFigureSend } from "../useFigureSend.ts";
import { type FigureTools, useFigureKeys, useFigureTools } from "../useFigureTools.ts";
import { useStageEdit } from "../useStageEdit.ts";
import AskNotes from "./AskNotes.tsx";
import { FigureBar } from "./FigureBar.tsx";
import { FigureSources } from "./FigureSources.tsx";
import { FigureStages } from "./FigureStages.tsx";
import { FigureToolbar } from "./FigureToolbar.tsx";

type FigureViewProps = {
  stack: Stack;
  shown: string;
  canvas?: CanvasContext;
  views?: ReactNode;
  onSend: (draft: Draft) => void;
};

export type CanvasContext = {
  others: readonly Stack[];
  titles: Readonly<Record<string, string>>;
  onOpen: (url: string) => void;
  onChanged: () => void;
};

const nothing = (): void => undefined;

type NewerVersion = {
  newest: string;
  url: string;
  isBusy: boolean;
  onOpen: (url: string) => void;
};

function useFollowNewest({ newest, url, isBusy, onOpen }: NewerVersion): void {
  const seen = useRef(newest);
  useEffect((): void => {
    if (seen.current === url && newest !== url && !isBusy) onOpen(newest);
    seen.current = newest;
  }, [newest, url, isBusy, onOpen]);
}

const diagramFailure = (title: string, refusal: string): string =>
  `The diagram "${title}" could not be drawn. Correct it and show it again under the same title.\n\n${refusal}`;

type FigureModel = {
  figure: FigureVersion;
  versionIndex: number;
  content: FigureContent;
  notes: FigureNotes;
  tools: FigureTools;
  sender: FigureSend;
  root: React.RefObject<HTMLDivElement | null>;
};

function useFigureModel(props: FigureViewProps): FigureModel {
  const { stack, shown, canvas, onSend } = props;
  const isCanvas = canvas !== undefined;
  const onOpen = canvas?.onOpen ?? nothing;
  const onChanged = canvas?.onChanged ?? nothing;
  const { versions } = stack;
  const versionIndex = versions.findLastIndex((version) => version.url === shown);
  const figure = versions[versionIndex];
  const noteKey = isCanvas ? figure.url : stack.key;
  const root = useRef<HTMLDivElement>(null);
  const content = useFigureContent(figure, isCanvas);
  const notes = useFigureNotes(noteKey);
  const tools = useFigureTools(noteKey);
  const isBusy = notes.notes.length > 0 || content.edits.dirty;
  useFollowNewest({ newest: versions[versions.length - 1].url, url: figure.url, isBusy, onOpen });
  const sender = useFigureSend({
    figure,
    versions,
    versionIndex,
    isCanvas,
    noteKey,
    content,
    notes,
    closePart: (): void => tools.setOpenPart(null),
    onOpen,
    onChanged,
    onSend,
  });
  useFigureKeys({ isEditable: content.isEditable, tools, edits: content.edits, root });
  return { figure, versionIndex, content, notes, tools, sender, root };
}

function isSendBlocked({ figure, content, sender }: FigureModel): boolean {
  const { spec, src, drawing, edits } = content;
  if (sender.sending) return true;
  if (figure.kind === "chart") return !spec;
  return figure.kind === "diagram" && (!src || (edits.dirty && drawing.why !== ""));
}

function FigureQuestions({ model }: { model: FigureModel }): ReactNode {
  const { figure, content, notes, tools, sender } = model;
  return (
    <AskNotes
      notes={notes.notes.map((note) => ({
        id: note.id,
        label: note.pick?.label ?? "",
        placed: note.spot !== null || note.pick !== undefined,
        text: note.text,
      }))}
      hint={hintFor({
        tool: tools.tool,
        kind: figure.kind,
        isEditable: content.isEditable,
        isFlowchart: content.flow !== null,
      })}
      failed={sender.failed}
      busy={isSendBlocked(model)}
      explainsWithoutNotes
      onText={(id: string, text: string): void =>
        notes.keep(notes.notes.map((note) => (note.id === id ? { ...note, text } : note)))
      }
      onDrop={(id: string): void => notes.keep(notes.notes.filter((note) => note.id !== id))}
      onAdd={(): void => notes.add(null)}
      onAsk={(intent: Intent, ids: readonly string[]): void =>
        void sender.send(
          intent,
          notes.notes.filter((note) => ids.includes(note.id)),
        )
      }
    />
  );
}

export default function FigureView(props: FigureViewProps): ReactNode {
  const { stack, canvas, views, onSend } = props;
  const model = useFigureModel(props);
  const { figure, content, notes, tools, sender, root } = model;
  const [look, setLook] = useState<Look>(WHOLE);
  const [comparedUrl, setComparedUrl] = useState("");
  const [fit, setFit] = useState(0);
  const stageEdits = useStageEdit({ figure, content, tools, root });
  const compared = [stack, ...(canvas?.others ?? [])]
    .flatMap((other) => other.versions)
    .find((version) => version.url === comparedUrl);
  const isDrawingBroken = figure.kind === "diagram" && content.drawing.why !== "";
  return (
    <div className="canvas figure" ref={root}>
      <FigureBar
        figure={figure}
        versionCount={stack.versions.length}
        isCanvas={canvas !== undefined}
        spec={content.spec}
        src={content.src}
        isDirty={content.edits.dirty}
        isSaveBlocked={sender.sending || isDrawingBroken}
        zoom={look.zoom}
        setLook={setLook}
        onFit={(): void => setFit(fit + 1)}
        root={root}
        onSave={(): void => void sender.save()}
        onRemove={(): void => void sender.remove()}
        views={views}
      />
      {canvas && (
        <FigureToolbar
          figure={figure}
          stack={stack}
          others={canvas.others}
          titles={canvas.titles}
          content={content}
          tools={tools}
          compared={comparedUrl}
          isComparing={compared !== undefined}
          onCompare={setComparedUrl}
          onOpen={canvas.onOpen}
        />
      )}
      {(figure.script || figure.data.length > 0) && (
        <FigureSources script={figure.script} data={figure.data} />
      )}
      <FigureStages
        figure={figure}
        content={content}
        tools={tools}
        notes={notes}
        edits={stageEdits}
        look={look}
        setLook={setLook}
        fit={fit}
        root={root}
        compared={compared}
        onFix={(refusal: string): void =>
          onSend({ text: diagramFailure(figure.title, refusal), images: [] })
        }
        onSend={(note: FigureNote): void => void sender.send("change", [note])}
        onKeep={(note: FigureNote): void => notes.keep([...notes.notes, note])}
      />
      <FigureQuestions model={model} />
    </div>
  );
}
