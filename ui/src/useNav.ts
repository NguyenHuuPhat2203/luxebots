import { useCallback, useState } from "react";
import type { PaneId } from "./panes";
import { useStoredText } from "./useStored";

/** Where the human is: the open chat (`""` the default web chat, `web:<8hex>`, `vscode:<8hex>`, kept for each project across reloads) and the
 *  line that scrolls into view and flashes once it is on screen (a search hit, or a row of the jobs and the agents; a
 *  collapsed card has none). Picking a chat brings the Chat pane to the front (on a narrow screen it is one tab among the
 *  panes). */
export function useNav(show: (id: PaneId) => void, repo: string) {
  const [selected, pickChat] = useStoredText(`chat:${repo}`);
  // the chats opened since the page loaded, and where in them the human stands: Back and Forward walk them
  const [trail, setTrail] = useState({ chats: [selected], at: 0 });
  const setSelected = useCallback(
    (chat: string) => {
      pickChat(chat);
      setTrail((t) =>
        t.chats[t.at] === chat ? t : { chats: [...t.chats.slice(0, t.at + 1), chat], at: t.at + 1 },
      );
      show("chat");
    },
    [show, pickChat],
  );
  const walk = (by: 1 | -1) => () => {
    const at = trail.at + by;
    pickChat(trail.chats[at]);
    setTrail({ ...trail, at });
    show("chat");
  };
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
  /** null: nowhere to go that way */
  const back = trail.at > 0 ? walk(-1) : null;
  const forward = trail.at < trail.chats.length - 1 ? walk(1) : null;
  return { selected, setSelected, newChat, back, forward, jump, jumpTo, openHit, clearJump };
}

export type Nav = ReturnType<typeof useNav>;
