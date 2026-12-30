import { type ReactNode, useState } from "react";
import type { PdfSpot } from "../../../src/core/wire.ts";
import { unsentQuestions } from "../pdf_drafts.ts";
import { placeKey, type TalkStyle } from "../pdf_spots.ts";
import type { Asked } from "../pdf_questions.ts";
import PdfTalk, { type PdfShower } from "./PdfTalk.tsx";
import type { PdfChatPort } from "./PdfFile.tsx";

type PdfQuestionCardProps = {
  draftPrefix: string;
  spot: PdfSpot;
  asked: readonly Asked[];
  talk: PdfChatPort;
  pdf: PdfShower;
  onAsk: (text: string) => Promise<string>;
  onClose: () => void;
  style: TalkStyle;
};

export default function PdfQuestionCard(props: PdfQuestionCardProps): ReactNode {
  const { draftPrefix, spot, asked, talk, pdf, onAsk, onClose, style } = props;
  const draftKey = `${draftPrefix}|${placeKey(spot)}`;
  const [typed, setTyped] = useState(() => unsentQuestions.get(draftKey) ?? "");
  const keep = (text: string): void => {
    unsentQuestions.set(draftKey, text);
    setTyped(text);
  };
  return (
    <PdfTalk
      spot={spot}
      asked={asked}
      state={talk}
      typed={typed}
      onTyped={keep}
      onAsk={onAsk}
      pdf={pdf}
      onNext={talk.next}
      onChat={talk.show}
      onClose={onClose}
      style={style}
    />
  );
}
