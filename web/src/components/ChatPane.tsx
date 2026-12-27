import { forkable } from "../chats";
import { contextOf, lastQueued, repoName } from "../dock";
import { headFeature, slipId } from "../slips";
import type { ModelPick, Opens } from "../types";
import type { ChatView } from "../useChatView";
import type { Feed } from "../useFeed";
import type { Nav } from "../useNav";
import type { SlipDock } from "../useSlipDock";
import type { Sending } from "../useSending";
import type { PanesApi } from "../usePanes";
import ChatHead from "./ChatHead";
import Composer from "./Composer";
import Jobs from "./Jobs";
import Log from "./Log";
import Queue from "./Queue";
import SlipCard from "./SlipCard";
import StatusLine from "./StatusLine";
import TodoPanel from "./TodoPanel";

/** The Chat pane: the chat's head, the slip in front, the transcript, the dock (what runs, the checklist, the queued
 *  messages), the composer and the status line. `composer` is what App holds for the composer: the model and effort its
 *  two selects pick (every line carries them), whether it has text (a gate that opens leaves the focus there), and how
 *  a bare command opens its UI. */
export default function ChatPane(p: {
  feed: Pick<Feed, "chats" | "features" | "subscribe" | "marks" | "me" | "msgs" | "rate">;
  nav: Pick<Nav, "selected" | "setSelected" | "newChat" | "jump" | "clearJump" | "jumpTo">;
  panes: Pick<PanesApi, "visible" | "show">;
  view: Pick<
    ChatView,
    | "fids"
    | "items"
    | "steps"
    | "tasks"
    | "results"
    | "gateTexts"
    | "turnRuns"
    | "rows"
    | "progress"
    | "history"
    | "agentCount"
  >;
  dock: Pick<SlipDock, "slip" | "reportAnswering" | "answer" | "composerSlip" | "approve">;
  sending: Sending;
  admin: boolean;
  composer: {
    pick: ModelPick;
    onPick: (pick: ModelPick) => void;
    hasText: boolean;
    onTyping: (typing: boolean) => void;
    onOpen: (ui: Opens, text: string) => void;
    setup: string | null;
  };
}) {
  const { feed, nav, panes, view, dock, sending: s } = p;
  const { selected } = nav;
  const { slip } = dock;
  const { visible, show } = panes;
  const waiting = feed.features.flatMap((f) => (f.waiting ? [{ id: f.id, ...f.waiting }] : []));
  return (
    <>
      <ChatHead
        chats={feed.chats}
        selected={selected}
        list={visible.has("chats")}
        admin={p.admin}
        onSelect={nav.setSelected}
        onNew={nav.newChat}
        onSend={s.send}
      />
      {slip && (
        <div className="gate-dock">
          <SlipCard
            key={`${slipId(slip)}|${slip.kind === "gate" ? slip.id : ""}`}
            fid={headFeature(slip, view.fids)}
            slip={slip}
            composerHasText={p.composer.hasText}
            onAnswering={dock.reportAnswering}
            onAnswer={dock.answer(slip)}
          />
        </div>
      )}
      <Log
        key={selected}
        chat={selected}
        subscribe={feed.subscribe}
        items={view.items}
        steps={view.steps}
        tasks={view.tasks}
        results={view.results}
        gateTexts={view.gateTexts}
        jump={nav.jump}
        onJumped={nav.clearJump}
        running={view.turnRuns}
        marks={feed.marks}
        waiting={new Set(s.queue.of(selected).steer.map((x) => x.id))}
        shown={visible.has("chat")}
        forking={
          forkable(selected)
            ? {
                fork: (row) => void s.forkFrom(row, null),
                resend: (row, text) => void s.forkFrom(row, text),
              }
            : null
        }
      />
      <div className="dock">
        {!visible.has("work") && (
          <Jobs rows={view.rows} onJump={nav.jumpTo} onAgents={() => show("work")} />
        )}
        {!visible.has("work") && view.progress && <TodoPanel todos={view.progress} />}
        <Queue
          queue={s.queue.of(selected)}
          onPromote={s.onPromote}
          onEdit={s.onEdit}
          onTakeBack={s.onTakeBack}
          onDelete={s.onDelete}
          onNext={s.onNext}
          turnRuns={view.turnRuns}
        />
      </div>
      <Composer
        features={feed.features.map((f) => f.id)}
        waiting={waiting}
        pick={p.composer.pick}
        onPick={p.composer.onPick}
        turnRuns={view.turnRuns}
        history={view.history}
        refill={s.refill}
        queued={lastQueued(s.queue.of(selected)) !== null}
        slip={dock.composerSlip}
        onSend={s.onSend}
        onFollowUp={s.onFollowUp}
        onDequeue={s.onDequeue}
        onApprove={(ok) => void dock.approve(ok)}
        onStop={s.onStop}
        onOpen={p.composer.onOpen}
        onTyping={p.composer.onTyping}
        setup={p.composer.setup}
      />
      <StatusLine
        repo={feed.me ? repoName(feed.me.repo) : ""}
        context={contextOf(feed.msgs, selected)}
        cost={feed.chats.find((c) => c.id === selected)?.cost_usd ?? 0}
        rate={feed.rate}
        agents={view.agentCount}
        onAgents={() => show("work")}
      />
    </>
  );
}
