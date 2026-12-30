import { useCallback, useEffect, useRef, useState } from "react";
import type { UsageBody } from "../../src/core/wire.ts";
import { request } from "./api.ts";
import { usePoll } from "./shared.tsx";

const REFRESH_DELAY_MS = 3000;

export function useUsage(isAsked: boolean): UsageBody | null {
  const [usage, setUsage] = useState<UsageBody | null>(null);
  const isWanted = useRef(isAsked);
  isWanted.current = isAsked;
  const refresh = useCallback(async (): Promise<void> => {
    const reply = await request<UsageBody | null>("/api/usage");
    if (isWanted.current) setUsage(reply.ok ? reply.body : null);
  }, []);
  useEffect(() => {
    if (!isAsked) return;
    void refresh();
    return (): void => setUsage(null);
  }, [isAsked, refresh]);
  usePoll(refresh, isAsked ? REFRESH_DELAY_MS : 0);
  return usage;
}
