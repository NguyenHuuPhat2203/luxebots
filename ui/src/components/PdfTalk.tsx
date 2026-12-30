import {
  type ChangeEvent,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { PdfSpot } from "../../../src/core/wire.ts";
import type { Asked } from "../pdf_questions.ts";
import type { TalkStyle } from "../pdf_spots.ts";
import Icon from "./Icon.tsx";
import Markdown from "./Markdown.tsx";

export type PdfChatState = { slip: boolean; paused: boolean };
export type PdfShower = { pages: number; show: (page: number, near: string[]) => void };

type PdfTalkProps = {
  spot: Pick<PdfSpot, "page" | "label" | "marks" | "quote">;
  asked: readonly Asked[];
  state: PdfChatState;
  typed: string;
  onTyped: (text: string) => void;
  onAsk: (text: string) => Promise<string>;
  pdf: PdfShower;
  onNext: () => void;
  onChat: () => void;
  onClose: () => void;
  style: TalkStyle;
};

type Following = {
  card: RefObject<HTMLElement | null>;
  lines: RefObject<HTMLDivElement | null>;
  followsAnswer: RefObject<boolean>;
};

function useFollowAnswer(last: Asked | undefined): Following {
  const card = useRef<HTMLElement>(null);
  const lines = useRef<HTMLDivElement>(null);
  const followsAnswer = useRef(true);
  useEffect(() => {
    const leave = (event: Event): void => {
      if (!card.current?.contains(event.target as Node)) followsAnswer.current = false;
    };
    addEventListener("wheel", leave, { passive: true });
    addEventListener("pointerdown", leave);
    return (): void => {
      removeEventListener("wheel", leave);
      removeEventListener("pointerdown", leave);
    };
  }, []);
  const progress = `${last?.id} ${last?.state} ${last?.answer}`;
  useEffect(() => {
    if (!progress || !followsAnswer.current) return;
    if (lines.current) lines.current.scrollTop = lines.current.scrollHeight;
    card.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [progress]);
  return { card, lines, followsAnswer };
}

type PdfExchangeProps = Pick<PdfTalkProps, "state" | "onNext" | "onChat"> & {
  question: Asked;
  pdf: PdfShower;
};

function PdfExchange({ question, state, pdf, onNext, onChat }: PdfExchangeProps): ReactNode {
  return (
    <div>
      <p className="pdf-ask">{question.ask}</p>
      {question.answer !== "" && <Markdown text={question.answer} pdf={pdf} />}
      {question.state === "queued" && (
        <p className="pdf-note" role="status">
          {state.paused
            ? "It waits: the chat's last turn was stopped or failed."
            : "It waits until the agent has done what it is at."}
          {state.paused && (
            <button type="button" className="ghost" onClick={onNext}>
              Send it now
            </button>
          )}
        </p>
      )}
      {question.state === "works" && (
        <p className="pdf-note" role="status">
          {state.slip ? "The agent needs your answer in the chat first." : "Working on it…"}
          {state.slip && (
            <button type="button" className="ghost" onClick={onChat}>
              Open the chat
            </button>
          )}
        </p>
      )}
      {question.state === "done" && question.answer === "" && (
        <p className="pdf-note" role="alert">
          {question.note || "The agent ended without an answer."}
        </p>
      )}
    </div>
  );
}

type PdfAskBoxProps = Pick<PdfTalkProps, "spot" | "asked" | "typed" | "onTyped" | "onChat"> & {
  field: RefObject<HTMLTextAreaElement | null>;
  isSending: boolean;
  ask: (text: string) => Promise<void>;
};

function PdfAskBox(props: PdfAskBoxProps): ReactNode {
  const { spot, asked, typed, onTyped, onChat, field, isSending, ask } = props;
  useEffect(() => field.current?.focus(), [field]);
  return (
    <>
      <textarea
        ref={field}
        rows={1}
        aria-label={`Ask about ${spot.label}`}
        placeholder={asked.length > 0 ? "Ask more" : "Ask about this"}
        value={typed}
        onFocus={(event: ReactFocusEvent<HTMLTextAreaElement>): void =>
          event.target.setSelectionRange(typed.length, typed.length)
        }
        onChange={(event: ChangeEvent<HTMLTextAreaElement>): void => onTyped(event.target.value)}
        onKeyDown={(event: ReactKeyboardEvent): void => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          void ask(typed);
        }}
      />
      <footer>
        {asked.length > 0 ? (
          <button
            type="button"
            className="ghost"
            title="The same words, in the chat"
            onClick={onChat}
          >
            Show in the chat
          </button>
        ) : (
          <button
            type="button"
            title="Ask the agent what this says, in plain words"
            disabled={isSending}
            onClick={(): void => void ask("Explain this in plain words.")}
          >
            Explain
          </button>
        )}
        <button
          type="button"
          className="primary"
          disabled={isSending || typed.trim() === ""}
          onClick={(): void => void ask(typed)}
        >
          Ask
        </button>
      </footer>
    </>
  );
}

function PdfTalkHeader({ spot, onClose }: Pick<PdfTalkProps, "spot" | "onClose">): ReactNode {
  return (
    <header>
      {spot.marks ? (
        <q title={spot.quote || spot.label}>{spot.label}</q>
      ) : (
        <b title={spot.label}>{spot.label}</b>
      )}
      <small>Page {spot.page}</small>
      <button
        type="button"
        className="icon-button"
        title="Close (Esc)"
        aria-label="Close"
        onClick={onClose}
      >
        <Icon name="x" />
      </button>
    </header>
  );
}

export default function PdfTalk(props: PdfTalkProps): ReactNode {
  const { spot, asked, state, typed, onTyped, onAsk, pdf, onNext, onChat, onClose } = props;
  const [failure, setFailure] = useState("");
  const [isSending, setIsSending] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const { card, lines, followsAnswer } = useFollowAnswer(asked.at(-1));
  const ask = async (text: string): Promise<void> => {
    if (isSending || text.trim() === "") return;
    setIsSending(true);
    followsAnswer.current = true;
    setFailure("");
    const why = await onAsk(text.trim());
    setIsSending(false);
    setFailure(why);
    if (why === "" && text === typed) onTyped("");
    field.current?.focus();
  };
  const answerPdf = useMemo(
    (): PdfShower => ({
      pages: pdf.pages,
      show: (page: number, near: string[]): void => {
        followsAnswer.current = false;
        pdf.show(page, near);
      },
    }),
    [pdf, followsAnswer],
  );
  return (
    <section
      className="pdf-talk"
      ref={card}
      style={props.style}
      aria-label={`Questions on ${spot.label}, page ${spot.page}`}
      onKeyDown={(event: ReactKeyboardEvent): void => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
    >
      <PdfTalkHeader spot={spot} onClose={onClose} />
      {asked.length > 0 && (
        <div className="pdf-lines" ref={lines}>
          {asked.map((question) => (
            <PdfExchange
              key={question.id}
              question={question}
              state={state}
              pdf={answerPdf}
              onNext={onNext}
              onChat={onChat}
            />
          ))}
        </div>
      )}
      {failure && <p role="alert">{failure}</p>}
      <PdfAskBox
        spot={spot}
        asked={asked}
        typed={typed}
        onTyped={onTyped}
        onChat={onChat}
        field={field}
        isSending={isSending}
        ask={ask}
      />
    </section>
  );
}
