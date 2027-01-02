import { type Dispatch, type SetStateAction, useCallback, useMemo, useState } from "react";
import type { Draft } from "./composer";
import { startBody } from "./agent_pick";
import { post } from "./api";
import { type ChatPaneView, useChatView } from "./useChatView";
import { type ComposerPick, useComposerPick } from "./useComposerPick";
import { type MessageActions, useSending } from "./useSending";
import { type SlipDock, useSlipDock } from "./useSlipDock";
import type { Workspace } from "./useWorkspace";

export type Conversation = ComposerPick & {
  view: ChatPaneView;
  dock: SlipDock;
  sending: MessageActions;
  hasComposerText: boolean;
  setHasComposerText: Dispatch<SetStateAction<boolean>>;
  flowsMoved: () => void;
  turnTeamOn: () => Promise<void>;
  sendNotes: (draft: Draft) => void;
  sendFigure: (draft: Draft, chat: string) => void;
};

type Flows = Pick<Conversation, "flowsMoved" | "turnTeamOn">;

function useFlows({ feed, nav, refresh }: Workspace): Flows {
  const { refreshSlips, refreshFeatures, notify } = feed;
  const { selected } = nav;
  const flowsMoved = useCallback((): void => {
    void refreshSlips();
    void refreshFeatures();
    refresh();
  }, [refreshSlips, refreshFeatures, refresh]);
  const turnTeamOn = useCallback(async (): Promise<void> => {
    const reply = await post("/api/settings", { command: "/settings flows on" });
    if (!reply.ok) notify(selected, reply.error);
    flowsMoved();
  }, [notify, selected, flowsMoved]);
  return useMemo(() => ({ flowsMoved, turnTeamOn }), [flowsMoved, turnTeamOn]);
}

type Notes = Pick<Conversation, "sendNotes" | "sendFigure">;

function useNotes(sending: MessageActions, { nav }: Workspace): Notes {
  const { selected, setSelected } = nav;
  const { onFollowUp } = sending;
  const sendNotes = useCallback(
    (draft: Draft): void => {
      onFollowUp(draft, selected);
      setSelected(selected);
    },
    [onFollowUp, selected, setSelected],
  );
  const sendFigure = useCallback(
    (draft: Draft, chat: string): void => {
      onFollowUp(draft, chat);
      setSelected(chat);
    },
    [onFollowUp, setSelected],
  );
  return useMemo(() => ({ sendNotes, sendFigure }), [sendNotes, sendFigure]);
}

export function useConversation(workspace: Workspace): Conversation {
  const { feed, nav, personal, status } = workspace;
  const picked = useComposerPick(status?.canUseCopies ?? false);
  const { pick, task, place } = picked;
  const view = useChatView(feed, nav.selected);
  const dock = useSlipDock(feed, nav.selected);
  const startsTask = view.toStart && personal;
  const sentPick = useMemo(() => {
    if (!startsTask) return pick;
    return { ...pick, ...startBody(task, place) };
  }, [startsTask, pick, task, place]);
  const sending = useSending({
    feed,
    selected: nav.selected,
    pick: sentPick,
    turnRuns: view.turnRuns,
    setSelected: nav.setSelected,
  });
  const [hasComposerText, setHasComposerText] = useState(false);
  const flows = useFlows(workspace);
  const notes = useNotes(sending, workspace);
  return useMemo(
    () => ({
      ...picked,
      ...flows,
      ...notes,
      view,
      dock,
      sending,
      hasComposerText,
      setHasComposerText,
    }),
    [picked, flows, notes, view, dock, sending, hasComposerText],
  );
}
