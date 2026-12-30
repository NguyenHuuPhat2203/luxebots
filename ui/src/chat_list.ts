// What the task list and the Team pane list: pure, no React and no DOM, so node checks it (tests/ui/chat_list.test.ts).
import type { SlipMessage, Chat, FeatureSummary } from "../../src/core/wire.ts";
import { slipBrief, slipChat, slipId, slipTitle, slipRole } from "./slips.ts";
import { stageOf } from "./feature_stage.ts";
import { INBOX, ROUTINES } from "./types.ts";

/** The chats that are not conversations but feeds: pinned at the end of the list, under their own names. */
const PINNED: Record<string, string> = { [INBOX]: "Inbox", [ROUTINES]: "Routines" };

/** The one a chat's work is done by until a feature says otherwise. */
export const DEVELOPER = "software-engineer";

/** What a chat is called: its feed's name, else its first line, else `Untitled` (`Web` for the default chat). */
export const chatName = (c: Pick<Chat, "id" | "title">) =>
  PINNED[c.id] ?? (c.title || (c.id ? "Untitled" : "Web"));

/** Whether the chat can be forked from one of its messages: the web's own and the terminal's (a chat app's, VS Code's and a feature's cannot). */
export const forkable = (chat: string): boolean => chat === "" || /^(web|tui):/.test(chat);

/** Whether nobody has asked for anything in a chat of the web yet, so who works on it and where is still to be picked: a
 *  `/command` typed first is no line of the human's. `known`: its row in the server's list, whose title is the first
 *  thing asked. */
export const unasked = (
  known: Pick<Chat, "title" | "source"> | undefined,
  lines: readonly object[], // a run among them has no `type`
): boolean =>
  (known === undefined || (known.source === "web" && known.title === "")) &&
  !lines.some((m) => "type" in m && m.type === "human");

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

/** How a chat stands beside its turn: what waits or goes on in it, whose face it shows, and whether that is a slip for
 *  the human (`waiting`) or a feature at work (`works`). */
export type ChatStanding = { say: string; who: string; waiting: boolean; works: boolean };

/** How the chats stand: the latest feature each one owns says it, and a slip that waits there says it first (a tool or
 *  change slip is in the chat it names, a gate in the chat its feature answers to). A chat with neither is not in it. */
export function standings(
  slips: readonly SlipMessage[],
  features: readonly FeatureSummary[],
): Map<string, ChatStanding> {
  const out = new Map<string, ChatStanding>();
  for (const f of features) {
    if (f.chat === null) continue;
    const { say, who, works = false } = stageOf(f);
    if (out.get(f.chat)?.works && !works) continue; // one at work beside one that ended
    out.set(f.chat, { say, who, waiting: false, works });
  }
  for (const a of slips) {
    const chat = slipChat(a, features);
    if (chat === null || out.get(chat)?.waiting) continue;
    out.set(chat, { say: slipBrief(a), who: slipRole(a, features), waiting: true, works: false });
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
  /** the role whose face it shows */
  who: string;
  /** its second line: what goes on in it and which app it came from; "" for neither */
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

/** The task list: a chat with a slip waiting under "Needs you", the others with an agent at work under "Working",
 *  the rest by the day of their last line (`now` in unix s; local days), newest first in each; empty sections are left
 *  out. Inbox and Routines are `pinned`, in that order, whatever they are doing. A chat whose first
 *  message is on its way, which the server does not list yet, is "New task". */
export function groupChats(p: {
  chats: readonly Chat[];
  selected: string;
  /** the open one is a new task nothing was said in yet: no row for it */
  fresh: boolean;
  standings: ReadonlyMap<string, ChatStanding>;
  running: ReadonlySet<string>;
  now: number;
}): { sections: Section[]; pinned: ChatRow[] } {
  const all: Chat[] =
    p.fresh || p.chats.some((c) => c.id === p.selected)
      ? [...p.chats]
      : [
          ...p.chats,
          {
            id: p.selected,
            title: "New task",
            updated: p.now,
            costUsd: 0,
            source: "web",
            running: false,
          },
        ];
  const rows = all.map((c): ChatRow => {
    const s = p.standings.get(c.id);
    const running = c.running || p.running.has(c.id) || !!s?.works;
    const source = sourceLabel(c.source);
    const say = [s?.say ?? (running ? "Working" : ""), source && `from ${source}`]
      .filter(Boolean)
      .join(", ");
    return {
      id: c.id,
      name: chatName(c),
      source,
      at: c.updated,
      running,
      waiting: !!s?.waiting,
      who: s?.who ?? DEVELOPER,
      say: say.replace(/^from/, "From"),
      selected: c.id === p.selected,
    };
  });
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

/** One slip of the Team pane's "Waiting for you" list: `chat` is where it opens (a gate whose feature no chat owns has
 *  none), `who` whose work it is. */
export type WaitingSlip = {
  id: string;
  head: string;
  sub: string;
  chat: string | null;
  who: string;
};

/** Every slip waiting in the project, for the Team pane: what it asks, and the chat (or the feature) it is about. */
export function waitingSlips(
  slips: readonly SlipMessage[],
  features: readonly FeatureSummary[],
  chats: readonly Pick<Chat, "id" | "title">[],
): WaitingSlip[] {
  return slips.map((a) => {
    const id = slipId(a);
    const f = features.find((x) => x.id === a.channel);
    const chat = slipChat(a, features);
    const named = chats.find((c) => c.id === chat);
    return {
      id,
      head: slipTitle(a),
      who: slipRole(a, features),
      sub:
        a.kind === "gate"
          ? f?.title || a.channel
          : named
            ? chatName(named)
            : chat
              ? chatName({ id: chat, title: "" })
              : "",
      chat,
    };
  });
}
