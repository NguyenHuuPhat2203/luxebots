import { useMemo } from "react";
import { waitingSlips } from "../chats";
import { post } from "../api";
import type { Act, JobRow } from "../jobrows";
import type { ChatView } from "../useChatView";
import type { Feed } from "../useFeed";
import type { Nav } from "../useNav";
import Work from "./Work";

/** The Work pane over the feed: every slip waiting (a click opens its chat and the slip), the features that ship, and the
 *  open chat's checklist, jobs and agents. `openSlip` brings a slip to the front in the chat that owns it. */
export default function WorkPane(p: {
  feed: Pick<Feed, "features" | "slips" | "chats" | "notify">;
  nav: Pick<Nav, "selected" | "jumpTo">;
  view: Pick<ChatView, "progress" | "rows">;
  admin: boolean;
  openSlip: (id: string, chat: string | null) => void;
}) {
  const { features, slips, chats, notify } = p.feed;
  const { selected } = p.nav;
  const waiting = useMemo(() => waitingSlips(slips, features, chats), [slips, features, chats]);
  const prs = useMemo(
    () =>
      features.filter((f) => f.pr != null || f.state === "shipping" || f.state === "ship_failed"),
    [features],
  );
  const retryPR = async (fid: string) => {
    const r = await post<{ reply?: string }>("/api/git", { command: `/git retry ${fid}` });
    if (!r.ok) notify(selected, r.error);
    else if (r.body.reply) notify(selected, r.body.reply);
  };
  /** Stop, Steer or Revive one agent of the Agents table: null when the server took it (its note is a line in the chat), else why not. */
  const actOn = async (row: JobRow, act: Act, text: string) => {
    if (!row.act) return "nothing to act on";
    const r = await post<{ note?: string }>(`/api/agents/${act}`, { ...row.act, text });
    if (!r.ok) return r.error;
    if (r.body.note) notify(selected, r.body.note);
    return null;
  };
  return (
    <Work
      waiting={waiting}
      onOpen={(n) => p.openSlip(n.id, n.chat)}
      prs={prs}
      onRetryPR={(fid) => void retryPR(fid)}
      todos={p.view.progress}
      rows={p.view.rows}
      onJump={p.nav.jumpTo}
      onAct={p.admin ? actOn : undefined}
    />
  );
}
