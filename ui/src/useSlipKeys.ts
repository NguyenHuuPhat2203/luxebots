import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SlipMessage } from "../../src/core/wire.ts";
import { canAnswer, claimAnswer, NO_KEY_GUARD, releaseAnswer, seeSlip } from "./slip_key_guard";
import { type Answer, slipId, toolOf } from "./slips";

export type AnswerSlip = (slip: SlipMessage) => (answer: Answer) => Promise<string | null>;

export type SlipKeyAnswer = {
  slip: { tool: string; since: number } | null;
  approve: (approved: boolean) => Promise<void>;
};

export function useSlipKeys(slip: SlipMessage | undefined, answer: AnswerSlip): SlipKeyAnswer {
  const guard = useRef(NO_KEY_GUARD);
  const [since, setSince] = useState(NO_KEY_GUARD.since);
  const id = slip ? slipId(slip) : "";
  useLayoutEffect(() => {
    guard.current = seeSlip(guard.current, id, Date.now());
    setSince(guard.current.since);
  }, [id]);
  const approve = useCallback(
    async (approved: boolean): Promise<void> => {
      if (!slip || !canAnswer(guard.current)) return;
      const claimed = guard.current.id;
      guard.current = claimAnswer(guard.current);
      if ((await answer(slip)({ approved, reason: "" })) !== null)
        guard.current = releaseAnswer(guard.current, claimed);
    },
    [slip, answer],
  );
  const tool = slip ? (toolOf(slip)?.tool ?? "tool") : null;
  const waiting = useMemo(() => (tool === null ? null : { tool, since }), [tool, since]);
  return useMemo(() => ({ slip: waiting, approve }), [waiting, approve]);
}
