import { useState } from "react";
import type { FigureEdit, FigureEdited, FigureVersion } from "../../src/core/wire.ts";
import { post, request } from "./api.ts";
import type { Intent } from "./ask_text.ts";
import { type FigureNote, notesText, type Stack } from "./canvas_view.ts";
import { changesOf } from "./chart_edits.ts";
import type { Draft, Pic } from "./composer.ts";
import { flattenMarks } from "./components/MarkedPicture.tsx";
import { chartPicture, markedPicture } from "./figure_pictures.ts";
import { chartSpecOf, type FigureContent, marksIn, wordsOf } from "./useFigureContent.ts";
import { type FigureNotes, moveDraft, saveDraft } from "./useFigureNotes.ts";

export type FigureSendArguments = {
  figure: FigureVersion;
  versions: Stack["versions"];
  versionIndex: number;
  isCanvas: boolean;
  noteKey: string;
  content: FigureContent;
  notes: FigureNotes;
  closePart: () => void;
  onOpen: (url: string) => void;
  onChanged: () => void;
  onSend: (draft: Draft) => void;
};

export type FigureSend = {
  failed: string;
  sending: boolean;
  save: () => Promise<void>;
  send: (intent: Intent, sent: readonly FigureNote[]) => Promise<void>;
  remove: () => Promise<void>;
};

async function editOf(figure: FigureVersion, content: FigureContent): Promise<FigureEdit | null> {
  const { now } = content.edits;
  if (now === null || content.base === null) return null;
  if (figure.kind === "image") {
    const marks = marksIn(now);
    const under = content.src ?? figure.url;
    return { marks, ...(marks.length > 0 ? { picture: await flattenMarks(under, marks) } : {}) };
  }
  if (figure.kind !== "chart") {
    const words = wordsOf(now);
    return words === null ? null : { source: words };
  }
  const before = chartSpecOf(content.base);
  const after = chartSpecOf(now);
  if (!before || !after) return null;
  return { source: JSON.stringify(after), said: changesOf(before, after) };
}

type Saver = () => Promise<FigureEdited | null>;

function makeSaver(args: FigureSendArguments, setFailed: (failed: string) => void): Saver {
  const { figure, content, notes, onChanged, onOpen } = args;
  return async (): Promise<FigureEdited | null> => {
    const body = await editOf(figure, content);
    if (body === null) return null;
    const reply = await post<FigureEdited>(`/api/canvas/${figure.id}`, body);
    if (!reply.ok) {
      setFailed(`It was not saved: ${reply.error}`);
      return null;
    }
    moveDraft(figure.url, reply.body.figure.url, notes.notes);
    content.edits.drop();
    onChanged();
    onOpen(reply.body.figure.url);
    return reply.body;
  };
}

async function picturesOf(
  target: FigureVersion,
  content: FigureContent,
  sent: readonly FigureNote[],
): Promise<Pic[]> {
  const picture = target.kind === "image" ? target.url : content.src;
  if (picture !== null) return [await markedPicture({ figure: target, src: picture, notes: sent })];
  if (!content.spec) return [];
  return [await chartPicture({ figure: target, spec: content.spec, notes: sent })];
}

async function sendNotes(
  args: FigureSendArguments,
  save: Saver,
  intent: Intent,
  sent: readonly FigureNote[],
): Promise<void> {
  const { figure, versionIndex, isCanvas, noteKey, content, notes, onSend } = args;
  const saved = content.edits.dirty ? await save() : { figure, version: versionIndex + 1 };
  if (!saved) return;
  const target = saved.figure;
  const images = await picturesOf(target, content, sent);
  const left = notes.notes.filter((note) => !sent.includes(note));
  saveDraft(isCanvas ? target.url : noteKey, left);
  notes.setNotes(left);
  onSend({ text: notesText(target, isCanvas ? saved.version : null, sent, intent), images });
}

export function useFigureSend(args: FigureSendArguments): FigureSend {
  const [failed, setFailed] = useState("");
  const [sending, setSending] = useState(false);
  const saveFigure = makeSaver(args, setFailed);
  const whileSending = async (failure: string, work: () => Promise<unknown>): Promise<void> => {
    args.closePart();
    setSending(true);
    setFailed("");
    try {
      await work();
    } catch {
      setFailed(failure);
    } finally {
      setSending(false);
    }
  };
  const save = (): Promise<void> =>
    whileSending("It was not saved: the picture could not be drawn.", saveFigure);
  const send = (intent: Intent, sent: readonly FigureNote[]): Promise<void> =>
    whileSending("The picture could not be drawn, so the notes were not sent.", () =>
      sendNotes(args, saveFigure, intent, sent),
    );
  const remove = async (): Promise<void> => {
    if (!confirm("Take this version off the Canvas? The project's own file stays.")) return;
    const { figure, versions, versionIndex, content, onOpen, onChanged } = args;
    const reply = await request(`/api/canvas/${figure.id}`, { method: "DELETE" });
    if (!reply.ok) return setFailed(reply.error);
    content.edits.drop();
    onOpen((versions[versionIndex - 1] ?? versions[versionIndex + 1])?.url ?? "");
    onChanged();
  };
  return { failed, sending, save, send, remove };
}
