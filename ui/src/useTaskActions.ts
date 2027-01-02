import { useCallback, useMemo } from "react";
import { post } from "./api";
import { useCtrlKey } from "./useCtrlKey";
import type { Conversation } from "./useConversation";
import type { Workspace } from "./useWorkspace";

export type TaskActions = {
  openChat: (chat: string) => void;
  deleteChat: (chat: string) => Promise<string>;
  startTask: () => void;
  openSlip: (id: string, chat: string | null) => void;
};

export function useTaskActions(
  { nav, side, tabs, feed, show }: Workspace,
  { view, dock }: Conversation,
): TaskActions {
  const { setSelected, newChat, forget: forgetNav } = nav;
  const { leave } = side;
  const { forget: forgetTabs } = tabs;
  const { refreshChats } = feed;
  const openChat = useCallback(
    (chat: string): void => {
      setSelected(chat);
      leave();
    },
    [setSelected, leave],
  );
  const deleteChat = useCallback(
    async (chat: string): Promise<string> => {
      const reply = await post("/api/chats/delete", { chat });
      if (!reply.ok) return reply.error;
      forgetTabs(chat);
      forgetNav(chat);
      void refreshChats();
      return "";
    },
    [forgetTabs, forgetNav, refreshChats],
  );
  const startTask = useCallback((): void => {
    if (!view.fresh) newChat();
    show("chat");
    leave();
  }, [view.fresh, newChat, show, leave]);
  useCtrlKey("n", startTask);
  const { setFront: setSlip } = dock;
  const openSlip = useCallback(
    (id: string, chat: string | null): void => {
      setSlip(id);
      if (chat !== null) setSelected(chat);
      else show("chat");
    },
    [setSlip, setSelected, show],
  );
  return useMemo(
    () => ({ openChat, deleteChat, startTask, openSlip }),
    [openChat, deleteChat, startTask, openSlip],
  );
}
