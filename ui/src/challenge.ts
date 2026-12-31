import type { ChannelMessage } from "../../src/core/wire.ts";

const ANALYST_ROLE: string = "software-engineer";
const HAS_NUMBER: RegExp = /\d/;

type Shown = ChannelMessage | { type: "run" };

function isAnalystText(item: Shown): item is Extract<ChannelMessage, { type: "trace" }> {
  return (
    item.type === "trace" &&
    item.kind === "text" &&
    item.role === ANALYST_ROLE &&
    !item.parent &&
    item.input?.thinking !== true
  );
}

export function answersToChallenge(items: readonly Shown[]): Set<number> {
  const answers = new Set<number>();
  let last: Extract<ChannelMessage, { type: "trace" }> | null = null;
  const endTurn = (): void => {
    if (last?.id !== undefined && HAS_NUMBER.test(last.text)) answers.add(last.id);
    last = null;
  };
  for (const item of items) {
    if (item.type === "human" && !item.told) endTurn();
    else if (isAnalystText(item)) last = item;
  }
  endTurn();
  return answers;
}

export function settledCards(items: readonly Shown[]): Set<string> {
  return new Set(
    items.flatMap((item) =>
      item.type === "notify" && item.settles !== undefined ? [item.settles] : [],
    ),
  );
}
