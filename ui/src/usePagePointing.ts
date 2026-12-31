import { type RefObject, useCallback, useState } from "react";
import { BoundedMap } from "./bounded_map.ts";
import type { Draft } from "./composer.ts";
import { overlay } from "./page_overlay.ts";
import { type PartNote, partFrom, partNotesText } from "./page_part_notes.ts";
import { pictureOfPage } from "./page_picture.ts";
import {
  EMPTY_DRAFT,
  picturesFor,
  type PointingDraft,
  withPointedNote,
  withShot,
  writtenNotes,
} from "./page_pointing.ts";
import type { WebviewElement } from "./useWebview.ts";

const MAX_DRAFT_TABS = 50;
const drafts = new BoundedMap<string, PointingDraft>(MAX_DRAFT_TABS);

type KeepDraft = (next: (draft: PointingDraft) => PointingDraft) => void;
type WebviewRef = RefObject<(WebviewElement & { getURL(): string }) | null>;

const draftOf = (tab: string): PointingDraft => drafts.get(tab) ?? EMPTY_DRAFT;

const askPage = <T>(webview: WebviewRef, code: string): Promise<T> =>
  webview.current?.executeJavaScript(code) as Promise<T>;

function ignoreReplacedPage(): void {}

function tellPageIfThere(webview: WebviewRef, code: string): void {
  void webview.current?.executeJavaScript(code).catch(ignoreReplacedPage);
}

const noteNumbersJson = (notes: readonly PartNote[]): string =>
  JSON.stringify(Object.fromEntries(notes.map((note) => [note.id, note.number])));

async function pickUntilStopped(tab: string, webview: WebviewRef, keep: KeepDraft): Promise<void> {
  try {
    await askPage(webview, `(${overlay})()`);
    for (;;) {
      const id = crypto.randomUUID();
      const answer = await askPage<unknown>(webview, `__luxebots.pick("${id}")`);
      const part = partFrom(answer, webview.current?.getURL() ?? "");
      if (!part) break;
      keep((draft) => withPointedNote(draft, part, id));
      const ids = await askPage<string[]>(
        webview,
        `__luxebots.show(${noteNumbersJson(draftOf(tab).notes)})`,
      );
      const pic = await pictureOfPage(webview.current);
      keep((draft) => withShot(draft, { pic, ids }));
    }
  } catch {
    return;
  }
}

export type PagePointing = {
  isPointing: boolean;
  setPointing: (isPointing: boolean) => void;
  notes: readonly PartNote[];
  point: () => Promise<void>;
  stop: () => void;
  write: (id: string, text: string) => void;
  remove: (id: string) => void;
  send: () => void;
};

export function usePagePointing(
  tab: string,
  shown: RefObject<WebviewElement | null>,
  onSend: (draft: Draft) => void,
): PagePointing {
  const webview = shown as WebviewRef;
  const [isPointing, setPointing] = useState(false);
  const [, redraw] = useState(0);
  const { notes } = draftOf(tab);
  const keep = useCallback<KeepDraft>(
    (next) => {
      drafts.set(tab, next(draftOf(tab)));
      redraw((count) => count + 1);
    },
    [tab],
  );
  const point = async (): Promise<void> => {
    setPointing(true);
    await pickUntilStopped(tab, webview, keep);
    setPointing(false);
  };
  const stop = (): void => tellPageIfThere(webview, "window.__luxebots?.stop()");
  const write = (id: string, text: string): void =>
    keep((draft) => ({
      ...draft,
      notes: draft.notes.map((note) => (note.id === id ? { ...note, text } : note)),
    }));
  const remove = (id: string): void => {
    const left = notes.filter((note) => note.id !== id);
    keep((draft) => ({ ...draft, notes: left }));
    tellPageIfThere(webview, `window.__luxebots?.show(${noteNumbersJson(left)})`);
  };
  const send = (): void => {
    const written = writtenNotes(notes);
    if (written.length === 0) return;
    const images = picturesFor(draftOf(tab), written);
    stop();
    keep(() => EMPTY_DRAFT);
    tellPageIfThere(webview, "window.__luxebots?.show({})");
    onSend({ text: partNotesText(written, images.length), images });
  };
  return { isPointing, setPointing, notes, point, stop, write, remove, send };
}
