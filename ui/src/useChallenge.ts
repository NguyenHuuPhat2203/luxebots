import { useMemo } from "react";
import { post } from "./api.ts";
import { answersToChallenge, settledCards } from "./challenge.ts";
import type { ChallengeActions, ChallengeChoice } from "./components/Challenge.tsx";
import type { TranscriptView } from "./feed.ts";
import type { ModelPick } from "./types.ts";

type ChallengeInput = {
  chat: string;
  items: TranscriptView["items"];
  isAnalysis: boolean;
  isRunning: boolean;
  pick: ModelPick;
  notify: (chat: string, text: string) => void;
};

export function useChallenge(input: ChallengeInput): ChallengeActions | null {
  const { chat, items, isAnalysis, isRunning, pick, notify } = input;
  const answers = useMemo(
    () => (isRunning ? new Set<number>() : answersToChallenge(items)),
    [items, isRunning],
  );
  const settled = useMemo(() => settledCards(items), [items]);
  return useMemo(() => {
    if (!isAnalysis) return null;
    const send = async (url: string, body: object): Promise<void> => {
      const reply = await post(url, { chat, model: pick.model, effort: pick.effort, ...body });
      if (!reply.ok) notify(chat, reply.error);
    };
    return {
      answers,
      settled,
      challenge: (row: number): void => void send("/api/challenge", { row }),
      settle: (card: string, choice: ChallengeChoice): void =>
        void send("/api/challenge/answer", { card, choice }),
    };
  }, [isAnalysis, answers, settled, chat, pick.model, pick.effort, notify]);
}
