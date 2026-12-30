import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PdfSpot } from "../../src/core/wire.ts";
import type { PdfChatPort } from "./components/PdfFile.tsx";
import type { Pic } from "./composer.ts";
import type { Spot } from "./file_tree.ts";
import type { Box } from "./pdf_layout.ts";
import { type Thread, threadsOf } from "./pdf_questions.ts";
import { type Doc, pictureOf } from "./pdf_reader.ts";
import { boxOn, type PageSize, samePlace, spotOfChoice } from "./pdf_spots.ts";
import type { PdfQuestionTarget } from "./pdf_words.ts";
import type { ScrollTarget } from "./usePdfViewport.ts";

const ASKED_MARGIN_PX: number = 40;

export type FreshPick = {
  readonly thread: string;
  readonly picture: Box;
  readonly x: number;
};

export type PdfQuestionsOptions = {
  readonly talk: PdfChatPort;
  readonly chat: string;
  readonly file: string;
  readonly pdf: Doc | null;
  readonly sizes: readonly PageSize[];
  readonly open: PdfSpot | null;
  readonly setOpen: (open: PdfSpot | null) => void;
};

export type PdfQuestions = {
  readonly threads: Thread[];
  readonly current: Thread | undefined;
  readonly fresh: FreshPick | null;
  readonly pick: (choice: PdfQuestionTarget, x: number) => void;
  readonly openThread: (thread: string) => void;
  readonly ask: (text: string) => Promise<string>;
};

export function usePdfQuestions(options: PdfQuestionsOptions): PdfQuestions {
  const { talk, chat, file, pdf, sizes, open, setOpen } = options;
  const { messages, queue, runs } = talk;
  const threads = useMemo(
    () => threadsOf(messages, queue, chat, file, runs),
    [messages, queue, chat, file, runs],
  );
  const current = threads.find((thread) => thread.spot.thread === open?.thread);
  const [fresh, setFresh] = useState<FreshPick | null>(null);
  const latestThreads = useRef(threads);
  latestThreads.current = threads;
  const pick = useCallback(
    (choice: PdfQuestionTarget, x: number): void => {
      const spot = spotOfChoice(choice, { thread: crypto.randomUUID(), file, sizes });
      const same = latestThreads.current.find((thread) => samePlace(thread.spot, spot))?.spot;
      setFresh({ thread: (same ?? spot).thread, picture: choice.picture, x });
      setOpen(same ?? spot);
    },
    [sizes, file, setOpen],
  );
  const openThread = useCallback(
    (thread: string): void => {
      const found = latestThreads.current.find((candidate) => candidate.spot.thread === thread);
      if (found) setOpen(found.spot);
    },
    [setOpen],
  );
  const ask = async (text: string): Promise<string> => {
    if (!open || !pdf) return "";
    const isFirst = !current;
    let images: Pic[] = [];
    if (isFirst) {
      const box = fresh?.thread === open.thread ? fresh.picture : boxOn(open, sizes[open.page - 1]);
      try {
        images = [await pictureOf(pdf, open.page, box, open.label)];
      } catch {
        return "The picture of this part could not be drawn, so nothing was sent.";
      }
    }
    const { around: _, ...again } = open;
    return talk.ask(text, images, isFirst ? open : { ...again, quote: "" });
  };
  return { threads, current, fresh, pick, openThread, ask };
}

export type WantedThreadOptions = {
  readonly wantedSpot: Spot | null;
  readonly isReady: boolean;
  readonly threads: readonly Thread[];
  readonly sizes: readonly PageSize[];
  readonly setOpen: (open: PdfSpot | null) => void;
  readonly scrollToPage: (target: ScrollTarget) => void;
};

export function useWantedThread(options: WantedThreadOptions): void {
  const { wantedSpot, isReady, threads, sizes, setOpen, scrollToPage } = options;
  const wanted = wantedSpot?.thread;
  const shownFor = useRef<Spot | null>(null);
  useEffect(() => {
    if (!wanted || !isReady || shownFor.current === wantedSpot) return;
    const thread = threads.find((candidate) => candidate.spot.thread === wanted);
    if (!thread) return;
    shownFor.current = wantedSpot;
    setOpen(thread.spot);
    const y = thread.spot.box[1] * sizes[thread.spot.page - 1].h;
    scrollToPage({ page: thread.spot.page, y, marginPx: ASKED_MARGIN_PX });
  }, [wanted, wantedSpot, isReady, threads, sizes, setOpen, scrollToPage]);
}
