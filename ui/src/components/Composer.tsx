import { useEffect, useId, useState } from "react";
import {
  atWord,
  canSend,
  type Draft,
  deniesOnSend,
  isStop,
  isTyping,
  type Pic,
  replaceAt,
} from "../composer.ts";
import type { Box, Mode, Opens, ModelPick } from "../types.ts";
import { useDropTarget } from "../useDropTarget.ts";
import { useComposerKeys } from "../useComposerKeys.ts";
import { useCommands } from "../useCommands.ts";
import { useFilePicker } from "../useFilePicker.ts";
import { useHistoryWalk } from "../useHistoryWalk.ts";
import { useImages } from "../useImages.ts";
import { usePalette } from "../usePalette.ts";
import { useRefill, useTextarea } from "../useTextarea.ts";
import CommandBox, { type WaitingFeature } from "./CommandBox.tsx";
import ComposerBar from "./ComposerBar.tsx";
import ComposerNotes from "./ComposerNotes.tsx";
import FilePicker from "./FilePicker.tsx";
import Palette from "./Palette.tsx";
import Thumbs from "./AttachmentList.tsx";
import "../styles/composer.css";

/** The one input. Text goes to the lobby; `/commands` go to the harness; a command whose
 *  arguments are a choice opens a CommandBox instead; a bare command that has a UI (`OPENS`) opens it through
 *  `onOpen` (with the bare line, which App sends when that UI is not on offer), from Enter and from the palette alike.
 *  `@` opens the workspace's files; images and PDFs come in by paste, drop or the paper clip. While the agent works Enter steers and
 *  Ctrl+Enter or Ctrl+Q queues a follow-up; Alt+Up or Shift+Up takes the last queued message back. While a tool call
 *  waits (`slip`) an empty input approves with Ctrl+Enter and denies with Esc, and Enter sends the text as a deny;
 *  `composerKey` decides what each key does. */
export default function Composer(p: {
  features: string[];
  waiting: WaitingFeature[];
  pick: ModelPick;
  onPick: (pick: ModelPick) => void;
  turnRuns: boolean; // the open chat's turn runs: Stop shows, Enter steers (App decides)
  history: readonly string[]; // this chat's sent lines, oldest first (Up/Down in an empty input)
  refill: { text: string; images: readonly Pic[]; n: number } | null; // App puts messages back (Edit, Esc, Alt+Up) before the typed text; a new `n` each time
  queued: boolean; // a queued message can be taken back (Alt+Up)
  slip: { tool: string; since: number } | null; // a tool call waits in this chat, and since when (ms, `Date.now()`)
  start: { mode: Mode; onMode: ((mode: Mode) => void) | null } | null; // a new task: who it goes to is picked here
  onSend: (d: Draft) => void; // Enter (Ctrl/Cmd+Enter when no turn runs); `/` lines too, always with images []
  onFollowUp: (d: Draft) => void; // Ctrl/Cmd+Enter or Ctrl+Q while a turn runs: after the turn
  onDequeue: () => void; // Alt+Up or Shift+Up
  onApprove: (approved: boolean) => void; // the waiting tool call: Ctrl+Enter, Esc
  onStop: () => void; // Esc (nothing open) or the Stop button, while a turn runs
  onOpen: (ui: Opens, text: string) => void;
  onTyping: (typing: boolean) => void; // there is text or an image in the input
  setup: string | null; // why no agent can run here, until the human sees to it
}) {
  const [text, setText] = useState("");
  const [box, setBox] = useState<Box | null>(null);
  const imgs = useImages();
  const { images } = imgs;
  const drop = useDropTarget(imgs.add);
  const ta = useTextarea(text);
  const { input, caret, setCaret, placeCaret } = ta;
  const walk = useHistoryWalk(p.history);
  const filesId = useId();
  const commands = useCommands();
  const palette = usePalette(text, commands.rows, { onOpen: p.onOpen, openBox: setBox, setText });
  const files = useFilePicker(palette.word === null ? atWord(text, caret) : null);
  const { onTyping, refill } = p;
  const { restore } = imgs;
  useEffect(() => onTyping(isTyping(text, images.length)), [text, images.length, onTyping]);
  // messages put back before the typed text (Edit, Esc, Alt+Up, a refused steer)
  useRefill(refill, ta, (next, pics) => {
    setText(next);
    walk.reset();
    restore(pics); // they were attached here
  });
  const starting = p.start !== null;
  useEffect(() => {
    if (starting) input.current?.focus(); // a new task is there to be typed
  }, [starting, input]);
  const chooseFile = (path: string) => {
    const at = atWord(text, caret);
    if (!at) return;
    const r = replaceAt(text, at, path);
    setText(r.text);
    placeCaret(r.caret);
    input.current?.focus();
  };
  const { send, keys } = useComposerKeys({
    text,
    setText,
    imgs,
    files,
    palette,
    walk,
    placeCaret,
    chooseFile,
    props: p,
  });
  const stop = isStop(!!p.turnRuns, text, images.length);
  const denying = !!p.slip && deniesOnSend(text, images.length);
  const open = palette.hits.length > 0 || files.hits.length > 0;
  return (
    <div className="composer-wrap">
      {/* a drop target; the `+` button is the keyboard way in */}
      <div className={drop.over ? "composer over" : "composer"} {...drop.drop}>
        {box && (
          <CommandBox
            key={box}
            box={box}
            features={p.features}
            waiting={p.waiting}
            run={(t) => p.onSend({ text: t, images: [] })}
            close={() => {
              setBox(null);
              input.current?.focus();
            }}
          />
        )}
        {palette.hits.length > 0 && (
          <Palette id={palette.id} hits={palette.hits} cur={palette.cur} pick={palette.choose} />
        )}
        {files.hits.length > 0 && (
          <FilePicker id={filesId} files={files.hits} cur={files.cur} pick={chooseFile} />
        )}
        {images.length > 0 && <Thumbs images={images} remove={imgs.remove} />}
        <textarea
          className="req"
          rows={p.start ? 2 : 1}
          role="combobox"
          aria-label="Message"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={files.hits.length > 0 ? filesId : palette.id}
          aria-activedescendant={
            files.hits.length > 0
              ? `${filesId}-${files.cur}`
              : palette.hits.length > 0
                ? `${palette.id}-${palette.cur}`
                : undefined
          }
          ref={input}
          value={text}
          placeholder={
            p.slip
              ? "A tool call waits: Ctrl+Enter approves, Esc denies, or type to deny it"
              : p.start
                ? p.start?.mode === "analysis"
                  ? "Ask about your data, or name a file to look into"
                  : "Describe a fix or a feature"
                : p.turnRuns
                  ? "Add something while they work"
                  : "Message the team, @ for files, / for commands"
          }
          onChange={(e) => {
            setText(e.target.value);
            setCaret(e.target.selectionStart);
            palette.reset();
            walk.reset();
            if (e.target.value === "/" && commands.rows.length === 0) void commands.load();
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={keys}
          onPaste={drop.paste}
        />
        <ComposerBar
          pick={p.pick}
          onPick={p.onPick}
          start={p.start}
          stop={stop}
          denying={denying}
          canSend={canSend(text, images.length)}
          attach={imgs.add}
          onSend={() => send({ followUp: false })}
          onStop={p.onStop}
        />
      </div>
      <ComposerNotes
        setup={p.setup}
        note={imgs.note}
        hasImages={images.length > 0}
        slip={p.slip}
        denying={denying}
      />
    </div>
  );
}
