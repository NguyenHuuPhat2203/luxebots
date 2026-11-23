import { useRef } from "react";
import type { AskMsg } from "../../src/wire.ts";
import { type Answer, slipId, toolOf } from "./asks";
import { canAnswer, claimAnswer, NO_SLIP, releaseAnswer, seeSlip } from "./slipkeys";

/** The composer's side of a tool call that waits in the open chat (`ask`: the tool slip in front, if any): what the
 *  composer shows of it (`slip`: the tool and since when, for its half second guard) and `approve`, which answers it
 *  from a key (Ctrl+Enter approves, Esc denies) once per slip until the server answers. `answer` sends it (App's, which
 *  also tells the chat when the server refuses). */
export function useSlipKeys(
  ask: AskMsg | undefined,
  answer: (m: AskMsg) => (a: Answer) => Promise<string | null>,
) {
  const state = useRef(NO_SLIP);
  state.current = seeSlip(state.current, ask ? slipId(ask) : "", Date.now());
  const approve = async (approved: boolean) => {
    if (!ask || !canAnswer(state.current)) return;
    const id = state.current.id;
    state.current = claimAnswer(state.current);
    if ((await answer(ask)({ approved, reason: "" })) !== null)
      state.current = releaseAnswer(state.current, id);
  };
  const slip = ask ? { tool: toolOf(ask)?.tool ?? "tool", since: state.current.at } : null;
  return { slip, approve };
}
