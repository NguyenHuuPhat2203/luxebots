import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { SlipMessage } from "../../src/core/wire.ts";
import { post } from "./api";
import { type Answer, answerBody, frontOf, keepFront, dockedSlips } from "./slips";
import type { Feed } from "./useFeed";
import { type AnswerSlip, type SlipKeyAnswer, useSlipKeys } from "./useSlipKeys";

const HTTP_CONFLICT = 409;

type DockFeed = Pick<Feed, "slips" | "features" | "notify" | "refreshSlips" | "refreshChats">;

export type SlipDock = {
  slip: SlipMessage | undefined;
  setFront: Dispatch<SetStateAction<string>>;
  reportAnswering: (id: string, isAnswering: boolean) => void;
  answer: AnswerSlip;
  composerSlip: SlipKeyAnswer["slip"];
  approve: SlipKeyAnswer["approve"];
};

function useAnswer(feed: DockFeed, selected: string): AnswerSlip {
  const { notify, refreshSlips, refreshChats } = feed;
  return useCallback(
    (slip: SlipMessage) =>
      async (answer: Answer): Promise<string | null> => {
        const reply = await post<{ note?: string }>("/api/slips/answer", answerBody(slip, answer));
        if (reply.ok) {
          if (reply.body.note) notify(selected, reply.body.note);
          if (answer.to) void refreshChats();
          return null;
        }
        if (reply.status === HTTP_CONFLICT) void refreshSlips();
        notify(selected, reply.error);
        return reply.error;
      },
    [selected, notify, refreshSlips, refreshChats],
  );
}

export function useSlipDock(feed: DockFeed, selected: string): SlipDock {
  const { slips, features } = feed;
  const docked = useMemo(() => dockedSlips(slips, selected, features), [slips, selected, features]);
  const [front, setFront] = useState("");
  const [answering, setAnswering] = useState("");
  const reportAnswering = useCallback(
    (id: string, isAnswering: boolean) =>
      setAnswering((current) => {
        if (isAnswering) return id;
        return current === id ? "" : current;
      }),
    [],
  );
  const slip = frontOf(docked, front, answering);
  useEffect(() => setFront((current) => keepFront(slips, current)), [slips]);
  const answer = useAnswer(feed, selected);
  const { slip: composerSlip, approve } = useSlipKeys(
    docked.find((candidate) => candidate.kind === "tool"),
    answer,
  );
  return useMemo(
    () => ({ slip, setFront, reportAnswering, answer, composerSlip, approve }),
    [slip, reportAnswering, answer, composerSlip, approve],
  );
}
