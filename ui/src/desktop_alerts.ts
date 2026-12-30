import type { Ended } from "./dock.ts";
import type { BellOpen, BellRow } from "./feed.ts";

export type EndedTurns = Readonly<Record<string, { ended: Ended; sequence: number }>>;
export type Alert = { tag: string; head: string; body: string; open: BellOpen };
export type Seen = { rows: ReadonlySet<string>; turns: Readonly<Record<string, number>> } | null;

const TURN_HEAD: { readonly done: string; readonly failed: string } = {
  done: "The developer is done",
  failed: "The turn failed",
} as const;

function turnAlerts(
  ended: EndedTurns,
  titles: Readonly<Record<string, string>>,
  seenTurns: Readonly<Record<string, number>>,
): Alert[] {
  return Object.entries(ended).flatMap(([chat, turn]): Alert[] => {
    if (
      turn.sequence <= (seenTurns[chat] ?? 0) ||
      (turn.ended !== "done" && turn.ended !== "failed")
    )
      return [];
    return [
      {
        tag: `turn:${chat}`,
        head: TURN_HEAD[turn.ended],
        body: titles[chat] ?? chat,
        open: { kind: "chat", chat },
      },
    ];
  });
}

export function newAlerts(
  need: readonly BellRow[],
  ended: EndedTurns,
  titles: Readonly<Record<string, string>>,
  seen: Seen,
): { raise: Alert[]; seen: NonNullable<Seen> } {
  const next: NonNullable<Seen> = {
    rows: new Set(need.map((row: BellRow): string => row.key)),
    turns: Object.fromEntries(Object.entries(ended).map(([chat, turn]) => [chat, turn.sequence])),
  };
  if (!seen) return { raise: [], seen: next };
  const rowAlerts: Alert[] = need
    .filter((row: BellRow): boolean => !seen.rows.has(row.key))
    .map(
      (row: BellRow): Alert => ({ tag: row.key, head: row.head, body: row.sub, open: row.open }),
    );
  return { raise: [...rowAlerts, ...turnAlerts(ended, titles, seen.turns)], seen: next };
}

export type AlertEnv = {
  permission: "default" | "granted" | "denied" | null;
  secure: boolean;
  broke: boolean;
};

export function whyAlertsUnavailable(environment: AlertEnv): string | null {
  if (environment.permission === null) return "This browser has no notifications.";
  if (!environment.secure) return "Needs https or localhost.";
  if (environment.broke) return "This browser cannot show notifications from a page.";
  if (environment.permission === "denied") return "Blocked in the browser's site settings.";
  return null;
}

export const alertsOn = (stored: boolean, environment: AlertEnv): boolean =>
  stored && whyAlertsUnavailable(environment) === null && environment.permission === "granted";
