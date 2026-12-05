import { useCallback, useEffect, useMemo, useState } from "react";
import type { SlipMsg } from "../../src/core/wire.ts";
import { post } from "./api";
import { type Answer, answerBody, frontOf, keepFront, shown } from "./slips";
import type { Feed } from "./useFeed";
import { useSlipKeys } from "./useSlipKeys";

/** The slips docked in the open chat: whatever waits on the human is pinned at the top of the chat (a feature's gate
 *  whichever chat is open, a change or a tool call in its own chat); `slip` is the one in front. The card being answered
 *  (typing a reject reason, or an answer on its way) keeps the front: a tool call that comes up meanwhile waits behind it,
 *  so its typed text and focus stay (`frontOf`). The bell's pick (`setFront`, a `slipId`) is for one slip: once that is
 *  answered or gone it is dropped, so a later slip is not held back. A tool call waiting in the open chat is answered by
 *  the composer's keys (`useSlipKeys`: Ctrl+Enter approves, Esc denies), also while a card being answered keeps the front. */
export function useSlipDock(
  feed: Pick<Feed, "slips" | "notify" | "refreshSlips">,
  selected: string,
) {
  const { slips, notify, refreshSlips } = feed;
  const docked = useMemo(() => shown(slips, selected), [slips, selected]);
  const [front, setFront] = useState("");
  const [answering, setAnswering] = useState("");
  const reportAnswering = useCallback(
    (id: string, on: boolean) => setAnswering((c) => (on ? id : c === id ? "" : c)),
    [],
  );
  const slip = frontOf(docked, front, answering);
  useEffect(() => setFront((f) => keepFront(slips, f)), [slips]);
  /** Null when the server took the answer, else its reason: the slip shows it, and so does a line in the open chat. A 409
   *  says the slip is not there any more (answered elsewhere): the list is asked again. A taken answer's note (what a
   *  Reject put back, a gate's next step) is a line in the chat too, as the chat apps print it. */
  const answer = (m: SlipMsg) => async (a: Answer) => {
    const r = await post<{ note?: string }>("/api/slips/answer", answerBody(m, a));
    if (r.ok) {
      if (r.body.note) notify(selected, r.body.note);
      return null;
    }
    if (r.status === 409) void refreshSlips();
    notify(selected, r.error);
    return r.error;
  };
  const { slip: composerSlip, approve } = useSlipKeys(
    docked.find((a) => a.kind === "tool"),
    answer,
  );
  return { slip, setFront, reportAnswering, answer, composerSlip, approve };
}

export type SlipDock = ReturnType<typeof useSlipDock>;
