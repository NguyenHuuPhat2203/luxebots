import type { ChatListing, FeatureSummary, SlipMessage } from "../../src/core/wire.ts";
import { agentOfChat } from "./agent_pick.ts";
import { projectUrl } from "./api.ts";
import { stageOf } from "./feature_stage.ts";
import { slipBrief, slipChat, slipId, slipRole, slipTitle } from "./slips.ts";
import { INBOX, ROUTINES } from "./types.ts";

const PINNED: Record<string, string> = { [INBOX]: "Inbox", [ROUTINES]: "Routines" };

export const DEVELOPER: string = "software-engineer";

export const chatName = (chat: Pick<ChatListing, "id" | "title">): string =>
  PINNED[chat.id] ?? (chat.title || (chat.id ? "Untitled" : "Web"));

export const forkable = (chat: string): boolean => chat === "" || /^(web|tui):/.test(chat);

export const unasked = (
  known: Pick<ChatListing, "title" | "source"> | undefined,
  lines: readonly object[],
): boolean =>
  (known === undefined || (known.source === "web" && known.title === "")) &&
  !lines.some((line: object): boolean => "type" in line && line.type === "human");

const SOURCES: Record<string, string> = {
  vscode: "VS Code",
  telegram: "Telegram",
  discord: "Discord",
  slack: "Slack",
  tui: "Terminal",
};

export function sourceLabel(source: string | null): string {
  if (!source || source === "web") return "";
  return SOURCES[source] ?? source;
}

export const exportHref = (chat: string, format: "md" | "html", raw: boolean): string =>
  projectUrl(`/api/export?channel=${encodeURIComponent(chat)}&format=${format}&raw=${raw ? 1 : 0}`);

export type ChatStanding = { say: string; who: string; waiting: boolean; works: boolean };

function addFeatureStandings(
  standingsByChat: Map<string, ChatStanding>,
  features: readonly FeatureSummary[],
): void {
  for (const feature of features) {
    if (feature.chat === null) continue;
    const { say, who, works = false } = stageOf(feature);
    if (standingsByChat.get(feature.chat)?.works && !works) continue;
    standingsByChat.set(feature.chat, { say, who, waiting: false, works });
  }
}

export function standings(
  slips: readonly SlipMessage[],
  features: readonly FeatureSummary[],
): Map<string, ChatStanding> {
  const standingsByChat: Map<string, ChatStanding> = new Map<string, ChatStanding>();
  addFeatureStandings(standingsByChat, features);
  for (const slip of slips) {
    const chat: string | null = slipChat(slip, features);
    if (chat === null || standingsByChat.get(chat)?.waiting) continue;
    standingsByChat.set(chat, {
      say: slipBrief(slip),
      who: slipRole(slip, features),
      waiting: true,
      works: false,
    });
  }
  return standingsByChat;
}

export type ChatRow = {
  id: string;
  name: string;
  source: string;
  updatedAt: number;
  running: boolean;
  waiting: boolean;
  who: string;
  say: string;
  selected: boolean;
};
export type Section = {
  key: "need" | "running" | "today" | "yesterday" | "earlier";
  label: string;
  rows: ChatRow[];
};

const LABELS: Record<Section["key"], string> = {
  need: "Needs you",
  running: "Working",
  today: "Today",
  yesterday: "Yesterday",
  earlier: "Earlier",
};

type ChatGrouping = {
  chats: readonly ChatListing[];
  selected: string;
  fresh: boolean;
  standings: ReadonlyMap<string, ChatStanding>;
  running: ReadonlySet<string>;
  now: number;
};

function listedChats({ chats, selected, fresh, now }: ChatGrouping): ChatListing[] {
  if (fresh || chats.some((chat: ChatListing): boolean => chat.id === selected)) return [...chats];
  return [
    ...chats,
    {
      id: selected,
      title: "New task",
      updatedAt: now,
      costUsd: 0,
      source: "web",
      running: false,
    },
  ];
}

function chatRow(chat: ChatListing, grouping: ChatGrouping): ChatRow {
  const standing: ChatStanding | undefined = grouping.standings.get(chat.id);
  const running: boolean = chat.running || grouping.running.has(chat.id) || !!standing?.works;
  const source: string = sourceLabel(chat.source);
  const say: string = [standing?.say ?? (running ? "Working" : ""), source && `from ${source}`]
    .filter(Boolean)
    .join(", ");
  return {
    id: chat.id,
    name: chatName(chat),
    source,
    updatedAt: chat.updatedAt,
    running,
    waiting: !!standing?.waiting,
    who: standing && standing.who !== DEVELOPER ? standing.who : agentOfChat(chat),
    say: say.replace(/^from/, "From"),
    selected: chat.id === grouping.selected,
  };
}

type DayStarts = { today: number; yesterday: number };

function dayStarts(now: number): DayStarts {
  const midnight: Date = new Date(now * 1000);
  midnight.setHours(0, 0, 0, 0);
  const today: number = midnight.getTime() / 1000;
  midnight.setDate(midnight.getDate() - 1);
  return { today, yesterday: midnight.getTime() / 1000 };
}

function sectionKey(row: ChatRow, days: DayStarts): Section["key"] {
  if (row.waiting) return "need";
  if (row.running) return "running";
  if (row.updatedAt >= days.today) return "today";
  return row.updatedAt >= days.yesterday ? "yesterday" : "earlier";
}

export function groupChats(grouping: ChatGrouping): { sections: Section[]; pinned: ChatRow[] } {
  const rows: ChatRow[] = listedChats(grouping).map(
    (chat: ChatListing): ChatRow => chatRow(chat, grouping),
  );
  const days: DayStarts = dayStarts(grouping.now);
  const bySection: Map<Section["key"], ChatRow[]> = new Map<Section["key"], ChatRow[]>();
  const pinned: ChatRow[] = [];
  for (const row of rows.sort((left, right) => right.updatedAt - left.updatedAt)) {
    if (row.id in PINNED) {
      pinned.push(row);
      continue;
    }
    const key: Section["key"] = sectionKey(row, days);
    const list: ChatRow[] = bySection.get(key) ?? [];
    list.push(row);
    bySection.set(key, list);
  }
  const sections: Section[] = (Object.keys(LABELS) as Section["key"][]).flatMap(
    (key): Section[] => {
      const list: ChatRow[] | undefined = bySection.get(key);
      return list ? [{ key, label: LABELS[key], rows: list }] : [];
    },
  );
  const order: string[] = Object.keys(PINNED);
  pinned.sort((left, right) => order.indexOf(left.id) - order.indexOf(right.id));
  return { sections, pinned };
}

export type WaitingSlip = {
  id: string;
  head: string;
  sub: string;
  chat: string | null;
  who: string;
};

function slipSubject(
  slip: SlipMessage,
  chat: string | null,
  lookup: {
    features: readonly FeatureSummary[];
    chats: readonly Pick<ChatListing, "id" | "title">[];
  },
): string {
  if (slip.kind === "gate")
    return lookup.features.find((item) => item.id === slip.channel)?.title || slip.channel;
  const named: Pick<ChatListing, "id" | "title"> | undefined = lookup.chats.find(
    (item) => item.id === chat,
  );
  if (named) return chatName(named);
  return chat ? chatName({ id: chat, title: "" }) : "";
}

export function waitingSlips(
  slips: readonly SlipMessage[],
  features: readonly FeatureSummary[],
  chats: readonly Pick<ChatListing, "id" | "title">[],
): WaitingSlip[] {
  return slips.map((slip: SlipMessage): WaitingSlip => {
    const chat: string | null = slipChat(slip, features);
    return {
      id: slipId(slip),
      head: slipTitle(slip),
      who: slipRole(slip, features),
      sub: slipSubject(slip, chat, { features, chats }),
      chat,
    };
  });
}
