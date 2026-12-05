import { useCallback, useState } from "react";
import type { PaneId } from "./panes";
import { useStoredText } from "./useStored";

/** Where the human is: the open chat (`""` the default web chat, `web:<8hex>`, `vscode:<8hex>`, survives reloads) and the
 *  line that scrolls into view and flashes once it is on screen (a search hit, or a row of the jobs and the agents; a
 *  collapsed card has none). Picking a chat brings the Chat pane to the front (on a narrow screen it is one tab among the
 *  panes). */
export function useNav(show: (id: PaneId) => void) {
  const [selected, pickChat] = useStoredText("chat");
  const setSelected = useCallback(
    (chat: string) => {
      pickChat(chat);
      show("chat");
    },
    [show, pickChat],
  );
  const newChat = () =>
    setSelected(
      `web:${Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, "0")).join("")}`,
    );
  const [jump, setJump] = useState<{ id: number } | null>(null);
  const jumpTo = useCallback(
    (id: number) => {
      setJump({ id });
      show("chat");
    },
    [show],
  );
  const openHit = useCallback(
    (chat: string, id: number) => {
      setSelected(chat);
      setJump({ id });
    },
    [setSelected],
  );
  const clearJump = useCallback(() => setJump(null), []);
  return { selected, setSelected, newChat, jump, jumpTo, openHit, clearJump };
}

export type Nav = ReturnType<typeof useNav>;
