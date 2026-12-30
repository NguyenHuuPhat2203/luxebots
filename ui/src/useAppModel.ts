import { useEffect, useMemo } from "react";
import type { StatusBody } from "../../src/core/wire.ts";
import { type ChatStanding, standings } from "./chat_list";
import { type Conversation, useConversation } from "./useConversation";
import { type Figures, useFigures } from "./useFigures";
import { type GitPaneState, useGitPaneState } from "./useGitPaneState";
import { type MiddleColumn, useMiddleColumn } from "./useMiddleColumn";
import { type ScreenLayout, useScreenLayout } from "./useScreenLayout";
import { type SettingsSheet, useSettingsSheet } from "./useSettingsSheet";
import { type TaskActions, useTaskActions } from "./useTaskActions";
import { useWorkspace, type Workspace } from "./useWorkspace";

export type AppModel = {
  workspace: Workspace;
  conversation: Conversation;
  git: GitPaneState;
  middle: MiddleColumn;
  settings: SettingsSheet;
  tasks: TaskActions;
  layout: ScreenLayout;
  figures: Figures;
  titles: Record<string, string>;
  standingByChat: ReadonlyMap<string, ChatStanding>;
};

type Lists = Pick<AppModel, "titles" | "standingByChat">;

function useLists({ feed }: Workspace): Lists {
  const { chats, slips, features } = feed;
  const titles = useMemo(
    () => Object.fromEntries(chats.map((chat) => [chat.id, chat.title])),
    [chats],
  );
  const standingByChat = useMemo(() => standings(slips, features), [slips, features]);
  return useMemo(() => ({ titles, standingByChat }), [titles, standingByChat]);
}

function useWaitingTitle(waiting: number): void {
  useEffect(() => {
    document.title = waiting ? `(${waiting}) luxebots` : "luxebots";
  }, [waiting]);
}

export function useAppModel(
  initial: StatusBody | null,
  onProject: (project: string) => void,
): AppModel {
  const workspace = useWorkspace(initial, onProject);
  const conversation = useConversation(workspace);
  useWaitingTitle(workspace.feed.slips.length);
  const tasks = useTaskActions(workspace, conversation);
  const figures = useFigures(workspace.feed.subscribe, !workspace.channel);
  const git = useGitPaneState(workspace);
  const middle = useMiddleColumn(workspace);
  const settings = useSettingsSheet(workspace, conversation);
  const layout = useScreenLayout(workspace, conversation.view.fresh, figures);
  const lists = useLists(workspace);
  return useMemo(
    () => ({ ...lists, workspace, conversation, git, middle, settings, tasks, layout, figures }),
    [lists, workspace, conversation, git, middle, settings, tasks, layout, figures],
  );
}
