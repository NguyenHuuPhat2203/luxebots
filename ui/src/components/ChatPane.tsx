import type { Approval, CopyTo } from "../../../src/core/wire.ts";
import { post } from "../api";
import { chatName, forkable, sourceLabel } from "../chat_list";
import { contextOf, lastQueued, repoName } from "../dock";
import { headFeature, slipId } from "../slips";
import type { Mode, ModelPick, Opens, TaskLocation } from "../types";
import type { ChatPaneView } from "../useChatView";
import type { Feed } from "../useFeed";
import type { Nav } from "../useNav";
import type { SlipDock } from "../useSlipDock";
import type { MessageActions } from "../useSending";
import type { PanesApi } from "../usePanes";
import ChatHead from "./ChatHead";
import Composer from "./Composer";
import Jobs from "./Jobs";
import Log from "./Transcript";
import Queue from "./Queue";
import SlipCard from "./SlipCard";
import { Hello, How } from "./NewTaskIntro";
import StatusLine from "./StatusLine";
import TodoPanel from "./TodoPanel";
import { LowMemoryWarning, useUsage } from "./Usage.tsx";
import Way from "./FeatureSteps";

/** The Chat pane: the chat's head with the way of its feature, the transcript, the slip in front, the dock (what runs, the
 *  checklist, the queued messages), the composer and the status line. A new task (`view.fresh`) is the composer in the
 *  middle, under the team's faces and the question. The composer is one and the same in both, so what is typed stays.
 *  `composer` is what App holds for it: the model and effort (every line carries them), whether it has text (a gate that
 *  opens leaves the focus there), and how a bare command opens its UI; `start` is who a new task goes to and where it works. */
export default function ChatPane(p: {
  feed: Pick<
    Feed,
    | "chats"
    | "features"
    | "slips"
    | "subscribe"
    | "marks"
    | "me"
    | "msgs"
    | "notify"
    | "refreshChats"
  >;
  nav: Pick<Nav, "selected" | "jump" | "clearJump" | "jumpTo">;
  panes: Pick<PanesApi, "offered" | "visible" | "show">;
  view: Pick<
    ChatPaneView,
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
    | "feature"
    | "fresh"
    | "toStart"
  >;
  dock: Pick<SlipDock, "slip" | "reportAnswering" | "answer" | "composerSlip" | "approve">;
  sending: MessageActions;
  admin: boolean;
  composer: {
    pick: ModelPick;
    onPick: (pick: ModelPick) => void;
    hasText: boolean;
    onTyping: (typing: boolean) => void;
    onOpen: (ui: Opens, text: string) => void;
    setup: string | null;
  };
  start: {
    name: string;
    mode: Mode;
    place: TaskLocation;
    onPlace: ((place: TaskLocation) => void) | null; // null: a task has no copy of this project to work in
    onMode: ((mode: Mode) => void) | null; // null: this server has no choice (a company server's web chat only reads)
    teamOn: boolean;
    onTurnOn: (() => void) | null;
    signedOut: boolean;
    onSignIn: (() => void) | null; // null: not from this page
    approval: Approval | null;
    onApproval: ((mode: Approval) => void) | null; // null: not changed from this page
  };
  /** the agents work on this computer, and this page may say what they use of it */
  machine: boolean;
}) {
  const { feed, nav, panes, view, dock, sending: s, start } = p;
  const { selected } = nav;
  const { slip } = dock;
  const { visible, show } = panes;
  const onAgents = panes.offered.includes("work") ? () => show("work") : undefined;
  const waiting = feed.features.flatMap((f) => (f.waiting ? [{ id: f.id, ...f.waiting }] : []));
  const chat = feed.chats.find((c) => c.id === selected);
  const repo = feed.me ? repoName(feed.me.repo) : "";
  const source = sourceLabel(chat?.source ?? null);
  const copy = chat?.copy ?? null;
  /** What the human picked for the task's copy; what came of it is a line of the chat. */
  const onCopy = async (to: CopyTo | "discard") => {
    const r = await post<{ note: string }>("/api/copy", { chat: selected, to });
    feed.notify(selected, r.ok ? r.body.note : r.error);
    void feed.refreshChats();
  };
  const { fresh } = view;
  const usage = useUsage(p.machine && (view.turnRuns || !!view.feature));
  const starts = fresh || (view.toStart && start.onMode !== null);
  const about = view.feature
    ? view.feature.branch
      ? `The whole team, on its own copy: ${view.feature.branch}`
      : "The whole team"
    : copy
      ? `One agent, on its own copy: ${copy.branch}`
      : starts
        ? "Nothing asked yet"
        : [
            chat?.analysis ? "Data analysis" : "One agent",
            repo && `in ${repo}`,
            source && `from ${source}`,
          ]
            .filter(Boolean)
            .join(", ");
  return (
    <div className={fresh ? "chat fresh" : "chat"}>
      {fresh ? (
        <Hello name={start.name} mode={start.onMode ? start.mode : "one"} />
      ) : (
        <>
          <ChatHead
            title={chatName(chat ?? { id: selected, title: "New task" })}
            about={about}
            selected={selected}
            onStop={view.turnRuns ? s.onStop : null}
            admin={p.admin}
            onSend={s.send}
            copy={copy}
            onCopy={(to) => void onCopy(to)}
          />
          {view.feature && <Way feature={view.feature} />}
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
            up={new Set(feed.slips.map(slipId))}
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
        </>
      )}
      {slip && (
        <div className="slip-dock">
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
      <div className="dock">
        {!visible.has("work") && <Jobs rows={view.rows} onJump={nav.jumpTo} onAgents={onAgents} />}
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
      <LowMemoryWarning key={selected} usage={usage} />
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
        start={starts ? { mode: start.mode, onMode: start.onMode } : null}
        onSend={(d) => s.onSend(d)}
        onFollowUp={s.onFollowUp}
        onDequeue={s.onDequeue}
        onApprove={(ok) => void dock.approve(ok)}
        onStop={s.onStop}
        onOpen={p.composer.onOpen}
        onTyping={p.composer.onTyping}
        setup={p.composer.setup}
      />
      {starts ? (
        start.onMode && (
          <How
            mode={start.mode}
            place={start.place}
            onPlace={start.onPlace}
            teamOn={start.teamOn}
            onTurnOn={start.onTurnOn}
            signedOut={start.signedOut}
            onSignIn={start.onSignIn}
            approval={start.approval}
            onApproval={start.onApproval}
          />
        )
      ) : (
        <StatusLine
          context={contextOf(feed.msgs, selected)}
          cost={chat?.costUsd ?? 0}
          agents={view.agentCount}
          usage={usage}
          onAgents={onAgents}
        />
      )}
    </div>
  );
}
