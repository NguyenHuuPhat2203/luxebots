import { useCallback, useEffect, useState } from "react";
import type { ModelsBody } from "../../src/core/wire.ts";
import { call } from "./api.ts";

/** What the server said last: shown at once by the next one who asks. */
let held: ModelsBody | null = null;

/** The models Claude Code offers (null: not known yet). `load(true)` has it asked again; else the server says what it knows. */
export function useModels() {
  const [body, setBody] = useState(held);
  const load = useCallback(async (again = false) => {
    const r = await call<ModelsBody>(`/api/models${again ? "?again=1" : ""}`);
    if (!r.ok) return;
    held = r.body;
    setBody(r.body);
  }, []);
  useEffect(() => void load(), [load]);
  return { body, models: body?.models ?? [], load };
}
