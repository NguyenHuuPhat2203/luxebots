import type { Ended } from "./dock.ts";
import type { BellOpen, BellRow } from "./feed.ts";

/** How a turn ended, as `Turns.ended` counts it (`n`: the ends seen since load). `unseen` ends no alert: nobody saw how. */
export type EndedTurns = Readonly<Record<string, { ended: Ended; n: number }>>;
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
    if (e.n <= (seen.turns[chat] ?? 0) || (e.ended !== "done" && e.ended !== "failed")) continue;
    raise.push({
      tag: `turn:${chat}`,
      head: TURN_HEAD[e.ended],
      body: titles[chat] ?? chat,
      open: { kind: "chat", chat },
    });
  }
  return { raise, seen: next };
}

/** What the page can do about notifications, as the browser tells it (`permission` null: no `Notification` at all). */
export type AlertEnv = {
  permission: "default" | "granted" | "denied" | null;
  secure: boolean;
  broke: boolean; // a `new Notification` threw on this page
};

/** Why desktop alerts cannot be turned on here, or null when they can. */
export function whyAlertsUnavailable(env: AlertEnv): string | null {
  if (env.permission === null) return "This browser has no notifications.";
  if (!env.secure) return "Needs https or localhost.";
  if (env.broke) return "This browser cannot show notifications from a page.";
  if (env.permission === "denied") return "Blocked in the browser's site settings.";
  return null;
}

/** Whether alerts are on in fact: chosen (`stored`), usable, and the browser's permission is granted (a permission reset to
 *  "Ask" shows off, though the choice is kept). */
export const alertsOn = (stored: boolean, env: AlertEnv): boolean =>
  stored && whyAlertsUnavailable(env) === null && env.permission === "granted";
