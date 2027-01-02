import type { KeyboardEvent } from "react";
import { canSend, composerKey, type Draft, type KeyAct, type KeyState } from "./composer";
import { OPENS } from "./types";
import type { useFilePicker } from "./useFilePicker";
import type { useHistoryWalk } from "./useHistoryWalk";
import type { useImages } from "./useImages";
import { isBox, type usePalette } from "./usePalette";

type ComposerProps = {
  turnRuns: boolean;
  queued: boolean;
  slip: { since: number } | null;
  onSend: (draft: Draft) => void;
  onFollowUp: (draft: Draft) => void;
  onDequeue: () => void;
  onApprove: (approved: boolean) => void;
  onStop: () => void;
};

type ComposerKeyParts = {
  text: string;
  setText: (text: string) => void;
  attachments: ReturnType<typeof useImages>;
  files: ReturnType<typeof useFilePicker>;
  palette: ReturnType<typeof usePalette>;
  walk: ReturnType<typeof useHistoryWalk>;
  placeCaret: (position: number) => void;
  chooseFile: (path: string) => void;
  props: ComposerProps;
};

type ComposerKeyEvent = KeyboardEvent<HTMLTextAreaElement>;

export type ComposerKeys = {
  send: (options: { followUp: boolean }) => void;
  keys: (event: ComposerKeyEvent) => void;
};

function sendTyped(parts: ComposerKeyParts, followUp: boolean): void {
  const { setText, attachments, files, palette, walk, props } = parts;
  const { images } = attachments;
  const text = parts.text.trim();
  if (!canSend(text, images.length)) return;
  if (isBox(text) || Object.hasOwn(OPENS, text)) {
    palette.choose(text);
    return;
  }
  const isCommand = text.startsWith("/");
  const draft = { text, images: isCommand ? [] : images };
  if (followUp && props.turnRuns && !isCommand) props.onFollowUp(draft);
  else props.onSend(draft);
  setText("");
  walk.reset();
  attachments.clearNote();
  files.reopen();
  if (!isCommand) attachments.clear();
}

const keyStateOf = ({ text, attachments, walk, props }: ComposerKeyParts): KeyState => ({
  turnRuns: props.turnRuns,
  empty: text.trim() === "" && attachments.images.length === 0,
  queued: props.queued,
  walking: text === "" || walk.walking,
  slipFor: props.slip ? Date.now() - props.slip.since : null,
});

function handleEscape(parts: ComposerKeyParts, event: ComposerKeyEvent): void {
  const { files, palette, props, setText } = parts;
  const isHandled = event.defaultPrevented || event.nativeEvent.isComposing;
  event.preventDefault();
  if (isHandled) return;
  if (files.hits.length > 0) files.close();
  else if (palette.hits.length > 0) setText("");
  else {
    const action = composerKey(event, keyStateOf(parts));
    if (action === "deny") props.onApprove(false);
    else if (action === "stop") props.onStop();
  }
}

function walkHistory(parts: ComposerKeyParts, key: string): void {
  const line = parts.walk.step(key === "ArrowUp" ? -1 : 1);
  if (line === null) return;
  parts.setText(line);
  parts.placeCaret(line.length);
}

function runAction(parts: ComposerKeyParts, action: KeyAct, key: string): void {
  const { props } = parts;
  const actions: Partial<Record<KeyAct, () => void>> = {
    send: () => sendTyped(parts, false),
    followUp: () => sendTyped(parts, true),
    dequeue: () => props.onDequeue(),
    approve: () => props.onApprove(true),
    history: () => walkHistory(parts, key),
  };
  actions[action]?.();
}

export function useComposerKeys(parts: ComposerKeyParts): ComposerKeys {
  const send = ({ followUp }: { followUp: boolean }): void => sendTyped(parts, followUp);
  const keys = (event: ComposerKeyEvent): void => {
    if (event.key === "Escape") {
      handleEscape(parts, event);
      return;
    }
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (parts.files.key(event, parts.chooseFile) || parts.palette.key(event)) return;
    const action = composerKey(event, keyStateOf(parts));
    if (action === null) return;
    event.preventDefault();
    runAction(parts, action, event.key);
  };
  return { send, keys };
}
