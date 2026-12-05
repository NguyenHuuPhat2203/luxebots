// What the Chats and Work panes list: pure, no React and no DOM, so node checks it (tests/web/chats.test.ts).
import type { SlipMsg, Chat, FeatureSummary } from "../../src/core/wire.ts";
import { slipId, slipTitle } from "./slips.ts";
import { INBOX, ROUTINES } from "./types.ts";

/** The chats that are not conversations but feeds: pinned at the end of the list, under their own names. */
const PINNED: Record<string, string> = { [INBOX]: "Inbox", [ROUTINES]: "Routines" };

/** What a chat is called: its feed's name, else its first line, else `Untitled` (`Web` for the default chat). */
export const chatName = (c: Pick<Chat, "id" | "title">) =>
  PINNED[c.id] ?? (c.title || (c.id ? "Untitled" : "Web"));

/** Whether the chat can be forked from one of its messages: the web's own and the terminal's (a chat app's, VS Code's and a feature's cannot). */
export const forkable = (chat: string): boolean => chat === "" || /^(web|tui):/.test(chat);

const SOURCES: Record<string, string> = {
  vscode: "VS Code",
  telegram: "Telegram",
  discord: "Discord",
  slack: "Slack",
  tui: "Terminal",
};

/** Where a chat lives, as a label: nothing for the web (the page's own chats), else the app's name. */
export function sourceLabel(source: string | null): string {
  if (!source || source === "web") return "";
  return SOURCES[source] ?? source;
}

/** Where a chat's export is downloaded from (`GET /api/export`): `raw` keeps its secrets and personal data. */
export const exportHref = (chat: string, format: "md" | "html", raw: boolean) =>
  `/api/export?channel=${encodeURIComponent(chat)}&format=${format}&raw=${raw ? 1 : 0}`;

/** The chats a slip waits in: a tool or change slip is in the chat it names, a gate in the chat its feature answers to. */
export function waitingChats(
  slips: readonly SlipMsg[],
  features: readonly FeatureSummary[],
): Set<string> {
  const out = new Set<string>();
  for (const a of slips) {
    const chat = a.kind === "gate" ? features.find((f) => f.id === a.channel)?.chat : a.channel;
    if (chat != null) out.add(chat);
  }
  return out;
}

export type ChatRow = {
  id: string;
  name: string;
  /** `""` for the web */
  source: string;
  /** unix s of its last dated line, 0 when it has none */
  at: number;
  running: boolean;
  /** a slip waits in it */
  waiting: boolean;
  selected: boolean;
};
export type Section = {
  key: "need" | "running" | "today" | "yesterday" | "earlier";
  label: string;
  rows: ChatRow[];
};

const LABELS: Record<Section["key"], string> = {
  need: "Needs you",
  running: "Running",
  today: "Today",
  yesterday: "Yesterday",
  earlier: "Earlier",
};

/** The list the Chats pane draws: a chat with a slip waiting under "Needs you", the others that run under "Running",
 *  the rest by the day of their last line (`now` in unix s; local days), newest first in each; empty sections are left
 *  out. Inbox and Routines are `pinned`, in that order, whatever they are doing. A chat that is open and not on the
 *  server yet (a new one has no line until its first message) is listed as "New chat". */
export function groupChats(p: {
  chats: readonly Chat[];
  selected: string;
  waiting: ReadonlySet<string>;
  running: ReadonlySet<string>;
  now: number;
}): { sections: Section[]; pinned: ChatRow[] } {
  const all: Chat[] = p.chats.some((c) => c.id === p.selected)
    ? [...p.chats]
    : [
        ...p.chats,
        {
          id: p.selected,
          title: "New chat",
          updated: p.now,
          cost_usd: 0,
          source: "web",
          running: false,
        },
      ];
  const rows = all.map(
    (c): ChatRow => ({
      id: c.id,
      name: chatName(c),
      source: sourceLabel(c.source),
      at: c.updated,
      running: c.running || p.running.has(c.id),
      waiting: p.waiting.has(c.id),
      selected: c.id === p.selected,
    }),
  );
  const midnight = new Date(p.now * 1000);
  midnight.setHours(0, 0, 0, 0);
  const today = midnight.getTime() / 1000;
  midnight.setDate(midnight.getDate() - 1);
  const yesterday = midnight.getTime() / 1000;

  const by = new Map<Section["key"], ChatRow[]>();
  const pinned: ChatRow[] = [];
  for (const r of [...rows].sort((a, b) => b.at - a.at)) {
    if (r.id in PINNED) {
      pinned.push(r);
      continue;
    }
    const key: Section["key"] = r.waiting
      ? "need"
      : r.running
        ? "running"
        : r.at >= today
          ? "today"
          : r.at >= yesterday
            ? "yesterday"
            : "earlier";
    by.set(key, [...(by.get(key) ?? []), r]);
  }
  const sections = (Object.keys(LABELS) as Section["key"][]).flatMap((key) => {
    const list = by.get(key);
    return list ? [{ key, label: LABELS[key], rows: list }] : [];
  });
  pinned.sort((a, b) => Object.keys(PINNED).indexOf(a.id) - Object.keys(PINNED).indexOf(b.id));
  return { sections, pinned };
}

/** One slip of the Work pane's "Waiting for you" list: `chat` is where it opens (a gate whose feature no chat owns has none). */
export type WaitingSlip = { id: string; head: string; sub: string; chat: string | null };

/** Every slip waiting in the project, for the Work pane: what it asks, and the chat (or the feature) it is about. */
export function waitingSlips(
  slips: readonly SlipMsg[],
  features: readonly FeatureSummary[],
  chats: readonly Pick<Chat, "id" | "title">[],
): WaitingSlip[] {
  return slips.map((a) => {
    const id = slipId(a);
    const f = features.find((x) => x.id === a.channel);
    const chat = a.kind === "gate" ? (f?.chat ?? null) : a.channel;
    const named = chats.find((c) => c.id === chat);
    return {
      id,
      head: slipTitle(a),
      sub:
        a.kind === "gate"
          ? [f?.title, a.channel].filter(Boolean).join(" · ")
          : named
            ? chatName(named)
            : chat
              ? chatName({ id: chat, title: "" })
              : "",
      chat,
    };
  });
}
