import { useCallback, useMemo, useState } from "react";
import type { Approval, StatusBody } from "../../src/core/wire.ts";
import { post, request } from "./api";

export type Status = {
  status: StatusBody | null;
  refresh: () => void;
  pickApproval: (mode: Approval) => Promise<void>;
};

export function useStatus(initial: StatusBody | null): Status {
  const [status, setStatus] = useState(initial);
  const refresh = useCallback(
    () =>
      void request<StatusBody>("/api/status").then((reply) => reply.ok && setStatus(reply.body)),
    [],
  );
  const pickApproval = useCallback(async (mode: Approval): Promise<void> => {
    const reply = await post("/api/settings", { command: `/settings approval ${mode}` });
    if (reply.ok) setStatus((current) => current && { ...current, approval: mode });
  }, []);
  return useMemo(() => ({ status, refresh, pickApproval }), [status, refresh, pickApproval]);
}
