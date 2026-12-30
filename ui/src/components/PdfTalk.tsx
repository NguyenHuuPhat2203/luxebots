import { type CSSProperties, useEffect, useRef, useState } from "react";
import type { PdfSpot } from "../../../src/core/wire.ts";
import type { Asked } from "../pdf_questions.ts";
import Icon from "./Icon.tsx";
import Markdown from "./Markdown.tsx";

/** What the chat does while a question waits: `slip`: the agent asks the human something there; `paused`: its queue does not
 *  run by itself. */
export type ChatState = { slip: boolean; paused: boolean };

/** The questions and answers on words or a part of a page, under them, and the field for the next. */
export default function PdfTalk(p: {
  spot: Pick<PdfSpot, "page" | "label" | "marks" | "quote">;
  asked: readonly Asked[];
  state: ChatState;
  /** what was typed and not sent */
  typed: string;
  onTyped: (text: string) => void;
  /** sends a question -> why it was not taken, or "" */
  onAsk: (text: string) => Promise<string>;
  /** the PDF's pages, and what shows one an answer names */
  pdf: { pages: number; show: (page: number, near: string[]) => void };
  onNext: () => void;
  onChat: () => void;
  onClose: () => void;
  style: CSSProperties;
}) {
  const { asked, typed, state } = p;
  const [failed, setFailed] = useState("");
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const lines = useRef<HTMLDivElement>(null);
  const ask = async (text: string) => {
    if (sending || text.trim() === "") return;
    setSending(true);
    follows.current = true;
    setFailed("");
    const why = await p.onAsk(text.trim());
    setSending(false);
    setFailed(why);
    if (why === "" && text === typed) p.onTyped("");
    field.current?.focus();
  };
  // the card and its last words stay in sight while they are written, until the human moves the page
  const box = useRef<HTMLElement>(null);
  const follows = useRef(true);
  useEffect(() => {
    const off = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) follows.current = false;
    };
    addEventListener("wheel", off, { passive: true });
    addEventListener("pointerdown", off);
    return () => {
      removeEventListener("wheel", off);
      removeEventListener("pointerdown", off);
    };
  }, []);
  const pdf = {
    pages: p.pdf.pages,
    show: (page: number, near: string[]) => {
      follows.current = false; // the human looks elsewhere now
      p.pdf.show(page, near);
    },
  };
  const last = asked.at(-1);
  // biome-ignore lint/correctness/useExhaustiveDependencies: new words are the trigger
  useEffect(() => {
    if (!follows.current) return;
    if (lines.current) lines.current.scrollTop = lines.current.scrollHeight;
    box.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [last?.answer, last?.id, last?.state]);
  return (
    <section
      className="pdf-talk"
      ref={box}
      style={p.style}
      aria-label={`Questions on ${p.spot.label}, page ${p.spot.page}`}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        p.onClose();
      }}
    >
      <header>
        {p.spot.marks ? (
          <q title={p.spot.quote || p.spot.label}>{p.spot.label}</q>
        ) : (
          <b title={p.spot.label}>{p.spot.label}</b>
        )}
        <small>Page {p.spot.page}</small>
        <button
          type="button"
          className="ib"
          title="Close (Esc)"
          aria-label="Close"
          onClick={p.onClose}
        >
          <Icon name="x" />
        </button>
      </header>
      {asked.length > 0 && (
        <div className="pdf-lines" ref={lines}>
          {asked.map((a) => (
            <div key={a.id}>
              <p className="pdf-ask">{a.ask}</p>
              {a.answer !== "" && <Markdown text={a.answer} pdf={pdf} />}
              {a.state === "queued" && (
                <p className="pdf-note" role="status">
                  {state.paused
                    ? "It waits: the chat's last turn was stopped or failed."
                    : "It waits until the agent has done what it is at."}
                  {state.paused && (
                    <button type="button" className="ghost" onClick={p.onNext}>
                      Send it now
                    </button>
                  )}
                </p>
              )}
              {a.state === "works" && (
                <p className="pdf-note" role="status">
                  {state.slip ? "The agent needs your answer in the chat first." : "Working on it…"}
                  {state.slip && (
                    <button type="button" className="ghost" onClick={p.onChat}>
                      Open the chat
                    </button>
                  )}
                </p>
              )}
              {a.state === "done" && a.answer === "" && (
                <p className="pdf-note" role="alert">
                  {a.note || "The agent ended without an answer."}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
      {failed && <p role="alert">{failed}</p>}
      <textarea
        ref={field}
        rows={1}
        // biome-ignore lint/a11y/noAutofocus: the human just picked this part, to ask about it
        autoFocus
        aria-label={`Ask about ${p.spot.label}`}
        placeholder={asked.length > 0 ? "Ask more" : "Ask about this"}
        value={typed}
        onFocus={(e) => e.target.setSelectionRange(typed.length, typed.length)} // on after what was typed before
        onChange={(e) => p.onTyped(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          void ask(typed);
        }}
      />
      <footer>
        {asked.length > 0 ? (
          <button
            type="button"
            className="ghost"
            title="The same words, in the chat"
            onClick={p.onChat}
          >
            Show in the chat
          </button>
        ) : (
          <button
            type="button"
            title="Ask the agent what this says, in plain words"
            disabled={sending}
            onClick={() => void ask("Explain this in plain words.")}
          >
            Explain
          </button>
        )}
        <button
          type="button"
          className="primary"
          disabled={sending || typed.trim() === ""}
          onClick={() => void ask(typed)}
        >
          Ask
        </button>
      </footer>
    </section>
  );
}
