import { useCallback, useEffect, useRef, useState } from "react";
import type { ChangeBody } from "../../src/core/wire.ts";
import { request } from "./api.ts";
import { type Change, Loader, touches } from "./change_view.ts";
import { type ChangeWrites, NO_WRITES, writesAfter } from "./change_writes.ts";
import type { Subscribe } from "./shared.tsx";

export type ChangeAnswer = { change: Change | null; writes: ChangeWrites };

export type ChangeFeed = {
  answer: ChangeAnswer | undefined;
  loadError: string;
  setLoadError: (error: string) => void;
  reload: () => void;
};

export function useChange(chat: string, subscribe: Subscribe): ChangeFeed {
  const [answer, setAnswer] = useState<ChangeAnswer>();
  const [loadError, setLoadError] = useState("");
  const loaderRef = useRef<Loader<Change | null> | null>(null);
  useEffect(() => {
    setAnswer(undefined);
    setLoadError("");
    let writes: ChangeWrites = NO_WRITES;
    const loader = new Loader<Change | null>(
      async () => {
        const reply = await request<ChangeBody>(`/api/changes?chat=${encodeURIComponent(chat)}`);
        if (!reply.ok) throw new Error(reply.error);
        return reply.body.change;
      },
      (change) => {
        setLoadError("");
        setAnswer({ change, writes });
      },
      setLoadError,
    );
    loaderRef.current = loader;
    loader.poke();
    const unsubscribe = subscribe((message) => {
      if (!touches(message, chat)) return;
      writes = writesAfter(writes, message);
      loader.poke();
    });
    return () => {
      unsubscribe();
      loader.stop();
    };
  }, [chat, subscribe]);
  const reload = useCallback((): void => loaderRef.current?.poke(), []);
  return { answer, loadError, setLoadError, reload };
}
