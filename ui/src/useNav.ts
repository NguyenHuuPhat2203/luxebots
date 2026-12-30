import { useCallback, useMemo, useState } from "react";
import type { PaneId } from "./pane_layout";
import { useStoredText } from "./useStored";

const CHAT_ID_BYTES = 4;

const newChatId = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(CHAT_ID_BYTES));
  return `web:${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
};

type Trail = { chats: string[]; index: number };

function trailWithout(trail: Trail, gone: string): Trail {
  const left = (chats: string[]): string[] => chats.filter((chat) => chat !== gone);
  const before = left(trail.chats.slice(0, trail.index + 1));
  return {
    chats: [...before, ...left(trail.chats.slice(trail.index + 1))],
    index: before.length - 1,
  };
}

function trailAt(trail: Trail, chat: string): Trail {
  if (trail.chats[trail.index] === chat) return trail;
  return { chats: [...trail.chats.slice(0, trail.index + 1), chat], index: trail.index + 1 };
}

export type Nav = {
  selected: string;
  setSelected: (chat: string) => void;
  newChat: () => void;
  back: (() => void) | null;
  forward: (() => void) | null;
  jump: { id: number } | null;
  jumpTo: (id: number) => void;
  openHit: (chat: string, id: number) => void;
  clearJump: () => void;
  forget: (chat: string) => void;
};

type Walk = Pick<Nav, "selected" | "setSelected" | "newChat" | "back" | "forward" | "forget">;

function useTrail(show: (id: PaneId) => void, repo: string): Walk {
  const [selected, pickChat] = useStoredText(`chat:${repo}`);
  const [trail, setTrail] = useState<Trail>({ chats: [selected], index: 0 });
  const setSelected = useCallback(
    (chat: string): void => {
      pickChat(chat);
      setTrail((previous) => trailAt(previous, chat));
      show("chat");
    },
    [show, pickChat],
  );
  const walk = useCallback(
    (offset: 1 | -1) => (): void => {
      const position = trail.index + offset;
      pickChat(trail.chats[position]);
      setTrail({ ...trail, index: position });
      show("chat");
    },
    [trail, pickChat, show],
  );
  const newChat = useCallback(() => setSelected(newChatId()), [setSelected]);
  const forget = useCallback(
    (chat: string): void => {
      if (chat === selected) newChat();
      setTrail((previous) => trailWithout(previous, chat));
    },
    [selected, newChat],
  );
  return useMemo(
    () => ({
      selected,
      setSelected,
      newChat,
      back: trail.index > 0 ? walk(-1) : null,
      forward: trail.index < trail.chats.length - 1 ? walk(1) : null,
      forget,
    }),
    [selected, setSelected, newChat, trail, walk, forget],
  );
}

export function useNav(show: (id: PaneId) => void, repo: string): Nav {
  const walk = useTrail(show, repo);
  const { setSelected } = walk;
  const [jump, setJump] = useState<{ id: number } | null>(null);
  const jumpTo = useCallback(
    (id: number): void => {
      setJump({ id });
      show("chat");
    },
    [show],
  );
  const openHit = useCallback(
    (chat: string, id: number): void => {
      setSelected(chat);
      setJump({ id });
    },
    [setSelected],
  );
  const clearJump = useCallback(() => setJump(null), []);
  return useMemo(
    () => ({ ...walk, jump, jumpTo, openHit, clearJump }),
    [walk, jump, jumpTo, openHit, clearJump],
  );
}
