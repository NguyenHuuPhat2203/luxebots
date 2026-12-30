import { useEffect, useState } from "react";
import type { ChannelMessage, SummaryBody } from "../../src/core/wire.ts";
import { request } from "./api.ts";
import { useRepoRoot } from "./blocks/openers.ts";
import { Loader } from "./change_view.ts";
import { mayChangeSummary } from "./table_refresh.ts";

export type Summary = SummaryBody | { why: string };

type ColumnSummaryArguments = {
  chat: string;
  file: string;
  sheet: string;
  isShown: boolean;
  subscribe: (listener: (message: ChannelMessage) => void) => () => void;
};

export function useColumnSummary({
  chat,
  file,
  sheet,
  isShown,
  subscribe,
}: ColumnSummaryArguments): Summary | null {
  const root = useRepoRoot();
  const [summary, setSummary] = useState<Summary | null>(null);
  useEffect((): (() => void) | undefined => {
    if (!isShown) return;
    const abortOnLeave = new AbortController();
    setSummary(null);
    const loader = new Loader<Summary>(
      async (): Promise<Summary> => {
        const query = new URLSearchParams({ chat, file, sheet });
        const reply = await request<Summary>(`/api/code/summary?${query}`, {
          signal: abortOnLeave.signal,
        });
        return reply.ok ? reply.body : { why: reply.error };
      },
      (body: Summary): void => {
        if (!abortOnLeave.signal.aborted) setSummary(body);
      },
      (why: string): void => setSummary({ why }),
    );
    loader.poke();
    const unsubscribe = subscribe((message: ChannelMessage): void => {
      if (mayChangeSummary(message, { chat, file, root })) loader.poke();
    });
    return (): void => {
      unsubscribe();
      loader.stop();
      abortOnLeave.abort();
    };
  }, [chat, file, sheet, root, subscribe, isShown]);
  return summary;
}
