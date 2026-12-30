import type { KeyboardEvent } from "react";
import { canSend, composerKey, type Draft } from "./composer";
import { OPENS } from "./types";
import type { useFilePicker } from "./useFilePicker";
import type { useHistoryWalk } from "./useHistoryWalk";
import type { useImages } from "./useImages";
import { isBox, type usePalette } from "./usePalette";

/** What the composer's keys need of the composer: its text and the parts that hold the rest of its state, and the props
 *  that say what App does with a send. */
type Parts = {
  text: string;
  setText: (text: string) => void;
  imgs: ReturnType<typeof useImages>;
  files: ReturnType<typeof useFilePicker>;
  palette: ReturnType<typeof usePalette>;
  walk: ReturnType<typeof useHistoryWalk>;
  placeCaret: (n: number) => void;
  chooseFile: (path: string) => void;
  props: {
    turnRuns: boolean;
    queued: boolean;
    slip: { since: number } | null;
    onSend: (d: Draft) => void;
    onFollowUp: (d: Draft) => void;
    onDequeue: () => void;
    onApprove: (approved: boolean) => void;
    onStop: () => void;
  };
};

/** What the composer does with a send and with a key: `send` (Enter, the round button, a bare command's palette), and
 *  `keys`, the textarea's key handler, in order: Escape closes the picker or palette, else denies the waiting call or
 *  stops the turn; then the `@` list and the palette take theirs; then `composerKey` decides. */
export function useComposerKeys(c: Parts) {
  const { text, setText, imgs, files, palette, walk, props: p } = c;
  const { images } = imgs;
  const send = (o: { followUp: boolean }) => {
    const t = text.trim();
    if (!canSend(t, images.length)) return;
    if (isBox(t) || Object.hasOwn(OPENS, t)) return palette.choose(t);
    const slash = t.startsWith("/");
    const d = { text: t, images: slash ? [] : images };
    if (o.followUp && p.turnRuns && !slash) p.onFollowUp(d);
    else p.onSend(d);
    setText("");
    walk.reset();
    imgs.clearNote();
    files.reopen();
    if (!slash) imgs.clear();
  };
  const keyState = () => ({
    turnRuns: p.turnRuns,
    empty: text.trim() === "" && images.length === 0,
    queued: p.queued,
    walking: text === "" || walk.walking,
    slipFor: p.slip ? Date.now() - p.slip.since : null,
  });
  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // A popover's Escape (useDismiss) already handled this key: it closed that and nothing else.
    if (e.key === "Escape") {
      // The input owns its Escape: it closes the picker or palette, else denies the waiting call or stops the turn, and never the Settings sheet,
      // which leaves a handled key alone. It is handled during IME composition too (which only ends the composition).
      const handled = e.defaultPrevented || e.nativeEvent.isComposing;
      e.preventDefault();
      if (handled) return;
      if (files.hits.length > 0) files.close();
      else if (palette.hits.length > 0) setText("");
      else {
        const act = composerKey(e, keyState());
        if (act === "deny") p.onApprove(false);
        else if (act === "stop") p.onStop();
      }
      return;
    }
    if (e.defaultPrevented || e.nativeEvent.isComposing) return;
    if (files.key(e, c.chooseFile) || palette.key(e)) return;
    const act = composerKey(e, keyState());
    if (act === null) return;
    e.preventDefault();
    if (act === "send") send({ followUp: false });
    else if (act === "followUp") send({ followUp: true });
    else if (act === "dequeue") p.onDequeue();
    else if (act === "approve") p.onApprove(true);
    else if (act === "history") {
      const line = walk.step(e.key === "ArrowUp" ? -1 : 1);
      if (line === null) return;
      setText(line);
      c.placeCaret(line.length);
    }
  };
  return { send, keys };
}
