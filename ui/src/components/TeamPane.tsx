import { useMemo } from "react";
import { waitingSlips } from "../chat_list";
import { post } from "../api";
import type { Act, JobRow } from "../job_rows";
import type { ChatPaneView } from "../useChatView";
import type { Feed } from "../useFeed";
import type { Nav } from "../useNav";
import Work from "./TeamBoard";

/** The Team pane over the feed: every slip waiting (a click opens its chat and the slip), the features that halted or ship, and the
 *  open chat's checklist, jobs and agents. `openSlip` brings a slip to the front in the chat that owns it. */
export default function WorkPane(p: {
  feed: Pick<Feed, "features" | "slips" | "chats" | "notify">;
  nav: Pick<Nav, "selected" | "jumpTo">;
  view: Pick<ChatPaneView, "progress" | "rows">;
  admin: boolean;
  openSlip: (id: string, chat: string | null) => void;
}) {
  const { features, slips, chats, notify } = p.feed;
  const { selected } = p.nav;
  const waiting = useMemo(() => waitingSlips(slips, features, chats), [slips, features, chats]);
  const prs = useMemo(
    () =>
      features.filter(
        (f) =>
          f.state !== "halted" &&
          (f.pr != null || f.state === "shipping" || f.state === "ship_failed"),
      ),
    [features],
  );
  const halted = useMemo(() => features.filter((f) => f.state === "halted"), [features]);
  const working = useMemo(
    () =>
      features.filter(
        (f) => !prs.includes(f) && !["halted", "deployed", "declined"].includes(f.state),
      ),
    [features, prs],
  );
  /** Retry, Cancel or Fix a feature, or put it ahead: its own notes say how it goes on, a refusal is told here. */
  const act = async (fid: string, what: "retry" | "fix" | "cancel" | "urgent", on = false) => {
    const r = await post(`/api/features/${fid}/${what}`, { reason: "", on });
    if (!r.ok) notify(selected, r.error);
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
      halted={halted}
      prs={prs}
      onRetry={(fid) => void act(fid, "retry")}
      onFix={(fid) => void act(fid, "fix")}
      onCancel={(fid) => void act(fid, "cancel")}
      working={working}
      onUrgent={(fid, on) => void act(fid, "urgent", on)}
      todos={p.view.progress}
      rows={p.view.rows}
      onJump={p.nav.jumpTo}
      onAct={p.admin ? actOn : undefined}
    />
  );
}
