import { useCallback, useEffect, useMemo, useState } from "react";
import type { CommandRow } from "../../src/core/wire.ts";
import { request } from "./api";

export type Commands = { rows: CommandRow[]; load: () => Promise<void> };

export function useCommands(): Commands {
  const [rows, setRows] = useState<CommandRow[]>([]);
  const load = useCallback(async (): Promise<void> => {
    const reply = await request<CommandRow[]>("/api/commands");
    if (reply.ok) setRows(reply.body);
  }, []);
  useEffect(() => void load(), [load]);
  return useMemo(() => ({ rows, load }), [rows, load]);
}
