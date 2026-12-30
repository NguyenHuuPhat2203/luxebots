import { useRef } from "react";
import type { SlipMessage } from "../../src/core/wire.ts";
import { type Answer, slipId, toolOf } from "./slips";
import { canAnswer, claimAnswer, NO_KEY_GUARD, releaseAnswer, seeSlip } from "./slip_key_guard";

/** The composer's side of a tool call that waits in the open chat (`slip`: the tool slip in front, if any): what the
 *  composer shows of it (`waiting`: the tool and since when, for its half second guard) and `approve`, which answers it
 *  from a key (Ctrl+Enter approves, Esc denies) once per slip until the server answers. `answer` sends it (App's, which
 *  also tells the chat when the server refuses). */
export function useSlipKeys(
  slip: SlipMessage | undefined,
  answer: (m: SlipMessage) => (a: Answer) => Promise<string | null>,
) {
  const state = useRef(NO_KEY_GUARD);
  state.current = seeSlip(state.current, slip ? slipId(slip) : "", Date.now());
  const approve = async (approved: boolean) => {
    if (!slip || !canAnswer(state.current)) return;
    const id = state.current.id;
    state.current = claimAnswer(state.current);
    if ((await answer(slip)({ approved, reason: "" })) !== null)
      state.current = releaseAnswer(state.current, id);
  };
  const waiting = slip ? { tool: toolOf(slip)?.tool ?? "tool", since: state.current.at } : null;
  return { slip: waiting, approve };
}
