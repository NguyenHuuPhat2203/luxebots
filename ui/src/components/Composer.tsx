import {
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
  useEffect,
  useId,
  useState,
} from "react";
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
import type { CommandBoxName, ModelPick, Opens } from "../types.ts";
import { useCommands } from "../useCommands.ts";
import { useComposerKeys } from "../useComposerKeys.ts";
import { useDropTarget } from "../useDropTarget.ts";
import { useFilePicker } from "../useFilePicker.ts";
import { useHistoryWalk } from "../useHistoryWalk.ts";
import { useImages } from "../useImages.ts";
import { usePalette } from "../usePalette.ts";
import { useRefill, useTextarea } from "../useTextarea.ts";
import AttachmentList from "./AttachmentList.tsx";
import CommandBox, { type WaitingFeature } from "./CommandBox.tsx";
import ComposerBar from "./ComposerBar.tsx";
import ComposerNotes from "./ComposerNotes.tsx";
import FilePicker from "./FilePicker.tsx";
import Palette from "./Palette.tsx";
import type { Mode } from "../../../src/core/wire.ts";
import "../styles/composer.css";

type ComposerProps = {
  features: string[];
  waiting: WaitingFeature[];
  pick: ModelPick;
  onPick: (pick: ModelPick) => void;
  turnRuns: boolean;
  history: readonly string[];
  refill: { text: string; images: readonly Pic[]; sequence: number } | null;
  queued: boolean;
  slip: { tool: string; since: number } | null;
  start: { mode: Mode; onMode: ((mode: Mode) => void) | null } | null;
  onSend: (draft: Draft) => void;
  onFollowUp: (draft: Draft) => void;
  onDequeue: () => void;
  onApprove: (approved: boolean) => void;
  onStop: () => void;
  onOpen: (surface: Opens, text: string) => void;
  onTyping: (typing: boolean) => void;
  setup: string | null;
};

type ComposerField = {
  text: string;
  setText: (text: string) => void;
  box: CommandBoxName | null;
  setBox: (box: CommandBoxName | null) => void;
  attachments: ReturnType<typeof useImages>;
  textarea: ReturnType<typeof useTextarea>;
  historyWalk: ReturnType<typeof useHistoryWalk>;
  commands: ReturnType<typeof useCommands>;
  palette: ReturnType<typeof usePalette>;
  files: ReturnType<typeof useFilePicker>;
  chooseFile: (path: string) => void;
  send: (options: { followUp: boolean }) => void;
  keys: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
};

function useComposerField(props: ComposerProps): ComposerField {
  const [text, setText] = useState("");
  const [box, setBox] = useState<CommandBoxName | null>(null);
  const attachments = useImages();
  const { images } = attachments;
  const textarea = useTextarea(text);
  const { input, caret, placeCaret } = textarea;
  const historyWalk = useHistoryWalk(props.history);
  const commands = useCommands();
  const palette = usePalette(text, commands.rows, {
    onOpen: props.onOpen,
    openBox: setBox,
    setText,
  });
  const files = useFilePicker(palette.word === null ? atWord(text, caret) : null);
  const { onTyping, refill } = props;
  const { restore } = attachments;
  useEffect(() => onTyping(isTyping(text, images.length)), [text, images.length, onTyping]);
  useRefill(refill, textarea, (next, restored) => {
    setText(next);
    historyWalk.reset();
    restore(restored);
  });
  const isStarting = props.start !== null;
  useEffect(() => {
    if (isStarting) input.current?.focus();
  }, [isStarting, input]);
  const chooseFile = (path: string): void => {
    const word = atWord(text, caret);
    if (!word) return;
    const replaced = replaceAt(text, word, path);
    setText(replaced.text);
    placeCaret(replaced.caret);
    input.current?.focus();
  };
  const { send, keys } = useComposerKeys({
    text,
    setText,
    attachments: attachments,
    files,
    palette,
    walk: historyWalk,
    placeCaret,
    chooseFile,
    props: {
      turnRuns: props.turnRuns,
      queued: props.queued,
      slip: props.slip,
      onSend: props.onSend,
      onFollowUp: props.onFollowUp,
      onDequeue: props.onDequeue,
      onApprove: props.onApprove,
      onStop: props.onStop,
    },
  });
  return {
    text,
    setText,
    box,
    setBox,
    attachments,
    textarea,
    historyWalk,
    commands,
    palette,
    files,
    chooseFile,
    send,
    keys,
  };
}

export default function Composer(props: ComposerProps): ReactNode {
  const field = useComposerField(props);
  const { attachments, box, setBox, palette, files, chooseFile, textarea, send, text } = field;
  const { images } = attachments;
  const dropTarget = useDropTarget(attachments.add);
  const filesId = useId();
  const showsStop = isStop(!!props.turnRuns, text, images.length);
  const isDenying = !!props.slip && deniesOnSend(text, images.length);
  return (
    <div className="composer-wrap">
      <div className={dropTarget.over ? "composer over" : "composer"} {...dropTarget.drop}>
        {box && (
          <CommandBox
            key={box}
            box={box}
            features={props.features}
            waiting={props.waiting}
            run={(line: string): void => props.onSend({ text: line, images: [] })}
            close={(): void => {
              setBox(null);
              textarea.input.current?.focus();
            }}
          />
        )}
        {palette.hits.length > 0 && (
          <Palette
            id={palette.id}
            hits={palette.hits}
            activeIndex={palette.selectedIndex}
            onPick={palette.choose}
          />
        )}
        {files.hits.length > 0 && (
          <FilePicker
            id={filesId}
            files={files.hits}
            chosenIndex={files.selectedIndex}
            onPick={chooseFile}
          />
        )}
        {images.length > 0 && <AttachmentList images={images} onRemove={attachments.remove} />}
        <MessageBox props={props} field={field} filesId={filesId} paste={dropTarget.paste} />
        <ComposerBar
          pick={props.pick}
          onPick={props.onPick}
          start={props.start}
          stop={showsStop}
          denying={isDenying}
          canSend={canSend(text, images.length)}
          attach={attachments.add}
          onSend={(): void => send({ followUp: false })}
          onStop={props.onStop}
        />
      </div>
      <ComposerNotes
        setup={props.setup}
        note={attachments.note}
        hasImages={images.length > 0}
        slip={props.slip}
        denying={isDenying}
      />
    </div>
  );
}

function placeholderFor({ slip, start, turnRuns }: ComposerProps): string {
  if (slip) return "A tool call waits: Ctrl+Enter approves, Esc denies, or type to deny it";
  if (start?.mode === "analysis") return "Ask about your data, or name a file to look into";
  if (start) return "Describe a fix or a feature";
  return turnRuns
    ? "Add something while they work"
    : "Message the team, @ for files, / for commands";
}

function activeOption({ files, palette }: ComposerField, filesId: string): string | undefined {
  if (files.hits.length > 0) return `${filesId}-${files.selectedIndex}`;
  return palette.hits.length > 0 ? `${palette.id}-${palette.selectedIndex}` : undefined;
}

type MessageBoxProps = {
  props: ComposerProps;
  field: ComposerField;
  filesId: string;
  paste: ReturnType<typeof useDropTarget>["paste"];
};

function MessageBox({ props, field, filesId, paste }: MessageBoxProps): ReactNode {
  const { text, setText, textarea, palette, files, historyWalk, commands, keys } = field;
  const { input, setCaret } = textarea;
  const isListOpen = palette.hits.length > 0 || files.hits.length > 0;
  return (
    <textarea
      className="request"
      rows={props.start ? 2 : 1}
      role="combobox"
      aria-label="Message"
      aria-autocomplete="list"
      aria-expanded={isListOpen}
      aria-controls={files.hits.length > 0 ? filesId : palette.id}
      aria-activedescendant={activeOption(field, filesId)}
      ref={input}
      value={text}
      placeholder={placeholderFor(props)}
      onChange={(event: ChangeEvent<HTMLTextAreaElement>): void => {
        setText(event.target.value);
        setCaret(event.target.selectionStart);
        palette.reset();
        historyWalk.reset();
        if (event.target.value === "/" && commands.rows.length === 0) void commands.load();
      }}
      onSelect={(event: SyntheticEvent<HTMLTextAreaElement>): void =>
        setCaret(event.currentTarget.selectionStart)
      }
      onKeyDown={keys}
      onPaste={paste}
    />
  );
}
