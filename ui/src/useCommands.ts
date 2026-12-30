import { useCallback, useEffect, useState } from "react";
import type { CommandRow } from "../../src/core/wire.ts";
import { request } from "./api";

/** The slash-command table the palette lists: asked at the start, and again on demand when it came back empty (the server
 *  did not answer; the next `/` asks again). */
export function useCommands() {
  const [rows, setRows] = useState<CommandRow[]>([]);
  const load = useCallback(async () => {
    const r = await request<CommandRow[]>("/api/commands");
    if (r.ok) setRows(r.body);
  }, []);
  useEffect(() => void load(), [load]);
  return { rows, load };
}
