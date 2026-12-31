import { type ReactNode, useMemo } from "react";
import type { Approval, ChatListing, CopyTo, CopyView } from "../../../src/core/wire.ts";
import { agentOfChat, singleName, type TaskPick } from "../agent_pick.ts";
import { post } from "../api";
import { chatName, forkable, sourceLabel } from "../chat_list";
import { linesOf } from "../feed";
import { contextOf, lastQueued, repoName } from "../dock";
import { headFeature, slipId } from "../slips";
import type { Draft } from "../composer";
import type { ModelPick, Opens, TaskLocation } from "../types";
import { useChallenge } from "../useChallenge";
import type { ChatPaneView } from "../useChatView";
import type { Feed } from "../useFeed";
import type { Nav } from "../useNav";
import type { PanesApi } from "../usePanes";
import type { MessageActions } from "../useSending";
import type { SlipDock } from "../useSlipDock";
import { ChallengeContext } from "./Challenge";
import ChatHead from "./ChatHead";
import Composer from "./Composer";
import Way from "./FeatureSteps";
import Jobs from "./Jobs";
import { TeamGreeting, ModeExplanation } from "./NewTaskIntro";
import Queue from "./Queue";
import SlipCard from "./SlipCard";
import StatusLine from "./StatusLine";
import TodoPanel from "./TodoPanel";
import Log from "./Transcript";
import { useUsage } from "../useUsage.ts";
import { LowMemoryWarning } from "./Usage.tsx";

type ChatPaneProps = {
  feed: Pick<
    Feed,
    | "chats"
    | "features"
    | "slips"
    | "subscribe"
    | "marks"
    | "access"
    | "channels"
    | "notify"
    | "refreshChats"
  >;
  nav: Pick<Nav, "selected" | "jump" | "clearJump" | "jumpTo">;
  panes: Pick<PanesApi, "offered" | "visible" | "show">;
  view: Pick<
    ChatPaneView,
    | "ownedFeatureIds"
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
    onOpen: (surface: Opens, text: string) => void;
    setup: string | null;
  };
  start: {
    name: string;
    task: TaskPick;
    place: TaskLocation;
    onPlace: ((place: TaskLocation) => void) | null;
    onTask: ((task: TaskPick) => void) | null;
    teamOn: boolean;
    onTurnOn: (() => void) | null;
    signedOut: boolean;
    onSignIn: (() => void) | null;
    approval: Approval | null;
    onApproval: ((mode: Approval) => void) | null;
  };
  machine: boolean;
};

type WorkSummaryFacts = {
  feature: { branch: string | null; squad?: "software" | "research" } | null;
  copy: CopyView | null;
  isStarting: boolean;
  chat: ChatListing | undefined;
  repo: string;
};

function workSummary({ feature, copy, isStarting, chat, repo }: WorkSummaryFacts): string {
  const squad = feature?.squad === "research" ? "Squad · Research" : "Squad · Software";
  if (feature) return feature.branch ? `${squad}, on its own copy: ${feature.branch}` : squad;
  const who = singleName(agentOfChat(chat));
  if (copy) return `${who}, on its own copy: ${copy.branch}`;
  if (isStarting) return "Nothing asked yet";
  const source = sourceLabel(chat?.source ?? null);
  return [who, repo && `in ${repo}`, source && `from ${source}`].filter(Boolean).join(", ");
}

export default function ChatPane(props: ChatPaneProps): ReactNode {
  const { feed, nav, panes, view, dock, sending, start, composer } = props;
  const { selected } = nav;
  const { slip } = dock;
  const onAgents = panes.offered.includes("work") ? (): void => panes.show("work") : undefined;
  const { features } = feed;
  const waiting = useMemo(
    () =>
      features.flatMap((feature) =>
        feature.waiting ? [{ id: feature.id, ...feature.waiting }] : [],
      ),
    [features],
  );
  const featureIds = useMemo(() => features.map((feature) => feature.id), [features]);
  const chat = feed.chats.find((entry) => entry.id === selected);
  const usage = useUsage(props.machine && (view.turnRuns || !!view.feature));
  const isStarting = view.fresh || (view.toStart && start.onTask !== null);
  const queue = sending.queue.stateOf(selected);
  return (
    <div className={view.fresh ? "chat fresh" : "chat"}>
      {view.fresh ? (
        <TeamGreeting name={start.name} task={start.task} onTask={start.onTask} />
      ) : (
        <ChatStream {...props} chat={chat} isStarting={isStarting} />
      )}
      {slip && (
        <div className="slip-dock">
          <SlipCard
            key={`${slipId(slip)}|${slip.kind === "gate" ? slip.id : ""}`}
            featureId={headFeature(slip, view.ownedFeatureIds)}
            slip={slip}
            composerHasText={composer.hasText}
            onAnswering={dock.reportAnswering}
            onAnswer={dock.answer(slip)}
          />
        </div>
      )}
      <WorkDock {...props} onAgents={onAgents} />
      <LowMemoryWarning key={selected} usage={usage} />
      <Composer
        features={featureIds}
        waiting={waiting}
        pick={composer.pick}
        onPick={composer.onPick}
        turnRuns={view.turnRuns}
        history={view.history}
        refill={sending.refill}
        queued={lastQueued(queue) !== null}
        slip={dock.composerSlip}
        start={isStarting ? { task: start.task, onTask: start.onTask } : null}
        onSend={(draft: Draft): void => void sending.onSend(draft)}
        onFollowUp={sending.onFollowUp}
        onDequeue={sending.onDequeue}
        onApprove={(isApproved: boolean): void => void dock.approve(isApproved)}
        onStop={sending.onStop}
        onOpen={composer.onOpen}
        onTyping={composer.onTyping}
        setup={composer.setup}
      />
      {isStarting ? (
        start.onTask && <StartOptions start={start} />
      ) : (
        <StatusLine
          context={contextOf(linesOf(feed.channels, selected))}
          cost={chat?.costUsd ?? 0}
          agents={view.agentCount}
          usage={usage}
          onAgents={onAgents}
        />
      )}
    </div>
  );
}

type ChatStreamProps = ChatPaneProps & { chat: ChatListing | undefined; isStarting: boolean };

type CopyAction = (destination: CopyTo | "discard") => Promise<void>;

function useCopyAction(feed: ChatPaneProps["feed"], selected: string): CopyAction {
  return async (destination: CopyTo | "discard"): Promise<void> => {
    const reply = await post<{ note: string }>("/api/copy", { chat: selected, to: destination });
    feed.notify(selected, reply.ok ? reply.body.note : reply.error);
    void feed.refreshChats();
  };
}

function ChatStream(props: ChatStreamProps): ReactNode {
  const { feed, nav, panes, view, sending, admin, chat, isStarting } = props;
  const { selected } = nav;
  const onCopy = useCopyAction(feed, selected);
  const copy = chat?.copy ?? null;
  const repo = feed.access ? repoName(feed.access.project) : "";
  const steering = sending.queue.stateOf(selected).steer;
  const waitingSteers = useMemo(() => new Set(steering.map((steer) => steer.id)), [steering]);
  const slipIds = useMemo(() => new Set(feed.slips.map(slipId)), [feed.slips]);
  const challenge = useChallenge({
    chat: selected,
    items: view.items,
    isAnalysis: chat?.analysis === true,
    isRunning: view.turnRuns,
    pick: props.composer.pick,
    notify: feed.notify,
  });
  return (
    <>
      <ChatHead
        title={chatName(chat ?? { id: selected, title: "New task" })}
        about={workSummary({ feature: view.feature, copy, isStarting, chat, repo })}
        selected={selected}
        onStop={view.turnRuns ? sending.onStop : null}
        admin={admin}
        onSend={sending.send}
        copy={copy}
        onCopy={(destination: CopyTo | "discard"): void => void onCopy(destination)}
      />
      {view.feature && <Way feature={view.feature} />}
      <ChallengeContext value={challenge}>
        <Log
          key={selected}
          chat={selected}
          developer={agentOfChat(chat)}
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
          pendingSteerIds={waitingSteers}
          openSlipIds={slipIds}
          isPaneVisible={panes.visible.has("chat")}
          forking={
            forkable(selected)
              ? {
                  fork: (row: number): void => void sending.forkFrom(row, null),
                  resend: (row: number, text: string): void => void sending.forkFrom(row, text),
                }
              : null
          }
        />
      </ChallengeContext>
    </>
  );
}

type WorkDockProps = ChatPaneProps & { onAgents: (() => void) | undefined };

function WorkDock({ panes, view, nav, sending, onAgents }: WorkDockProps): ReactNode {
  const isWorkShown = panes.visible.has("work");
  return (
    <div className="dock">
      {!isWorkShown && <Jobs rows={view.rows} onJump={nav.jumpTo} onAgents={onAgents} />}
      {!isWorkShown && view.progress && <TodoPanel todos={view.progress} />}
      <Queue
        queue={sending.queue.stateOf(nav.selected)}
        onPromote={sending.onPromote}
        onEditFollowUp={sending.onEdit}
        onTakeBackSteer={sending.onTakeBack}
        onDelete={sending.onDelete}
        onNext={sending.onNext}
        isTurnRunning={view.turnRuns}
      />
    </div>
  );
}

function StartOptions({ start }: { start: ChatPaneProps["start"] }): ReactNode {
  return (
    <ModeExplanation
      task={start.task}
      place={start.place}
      onPlace={start.onPlace}
      teamOn={start.teamOn}
      onTurnOn={start.onTurnOn}
      signedOut={start.signedOut}
      onSignIn={start.onSignIn}
      approval={start.approval}
      onApproval={start.onApproval}
    />
  );
}
