import { useCallback, useEffect, useMemo, useState } from "react";
import type { ModelsBody } from "../../src/core/wire.ts";
import { request } from "./api.ts";

let cachedModels: ModelsBody | null = null;
const NO_MODELS: ModelsBody["models"] = [];

export type Models = {
  body: ModelsBody | null;
  models: ModelsBody["models"];
  load: (again?: boolean) => Promise<void>;
};

export function useModels(): Models {
  const [body, setBody] = useState(cachedModels);
  const load = useCallback(async (again = false): Promise<void> => {
    const reply = await request<ModelsBody>(`/api/models${again ? "?again=1" : ""}`);
    if (!reply.ok) return;
    cachedModels = reply.body;
    setBody(reply.body);
  }, []);
  useEffect(() => void load(), [load]);
  return useMemo(() => ({ body, models: body?.models ?? NO_MODELS, load }), [body, load]);
}
