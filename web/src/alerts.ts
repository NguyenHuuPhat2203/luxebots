import type { BellOpen, BellRow } from "./feed.ts";

/** How a turn ended, as `Turns.ended` counts it (`n`: the ends seen since load). */
export type EndedTurns = Readonly<
  Record<string, { ended: "done" | "stopped" | "failed"; n: number }>
>;
/** One desktop notification to raise: `tag` makes a later one replace an earlier one, `open` is what a click opens. */
export type Alert = { tag: string; head: string; body: string; open: BellOpen };
/** What was already seen: the keys of the "Needs you" rows and, per chat, how many turn ends. `null` before the first look. */
export type Seen = { rows: ReadonlySet<string>; turns: Readonly<Record<string, number>> } | null;

const TURN_HEAD = { done: "The developer is done", failed: "The turn failed" } as const;

/** What is news now: a "Needs you" row not seen at the last look, a turn end (`done` or `failed`) with a new count.
 *  The first look (`seen` null) only remembers: what was there at load is not news. A row that left and came back is new again. */
export function newAlerts(
  need: readonly BellRow[],
  ended: EndedTurns,
  titles: Readonly<Record<string, string>>,
  seen: Seen,
): { raise: Alert[]; seen: NonNullable<Seen> } {
  const next = {
    rows: new Set(need.map((r) => r.key)),
    turns: Object.fromEntries(Object.entries(ended).map(([chat, e]) => [chat, e.n])),
  };
  if (!seen) return { raise: [], seen: next };
  const raise: Alert[] = need
    .filter((r) => !seen.rows.has(r.key))
    .map((r) => ({ tag: r.key, head: r.head, body: r.sub, open: r.open }));
  for (const [chat, e] of Object.entries(ended)) {
    if (e.n <= (seen.turns[chat] ?? 0) || e.ended === "stopped") continue;
    raise.push({
      tag: `turn:${chat}`,
      head: TURN_HEAD[e.ended],
      body: titles[chat] ?? chat,
      open: { kind: "chat", chat },
    });
  }
  return { raise, seen: next };
}
