import { useCallback, useEffect, useRef, useState } from "react";
import type { CanvasBody, FigureVersion } from "../../src/core/wire.ts";
import { request } from "./api.ts";
import { touchesCanvas } from "./canvas_view.ts";
import { Loader } from "./change_view.ts";
import type { Subscribe } from "./shared.tsx";

/** Every figure of the project (null: not read yet), asked again when a message may have changed the list and when `reload`
 *  says so. `on` false: the page has no Canvas. */
export function useFigures(subscribe: Subscribe, on: boolean) {
  const [figures, setFigures] = useState<FigureVersion[] | null>(null);
  const [why, setWhy] = useState("");
  const loader = useRef<Loader<FigureVersion[]> | null>(null);
  useEffect(() => {
    if (!on) return;
    const l = new Loader<FigureVersion[]>(
      async () => {
        const r = await request<CanvasBody>("/api/canvas");
        if (!r.ok) throw new Error(r.error);
        return r.body.figures;
      },
      (f) => {
        setWhy("");
        setFigures(f);
      },
      setWhy,
    );
    loader.current = l;
    l.poke();
    const off = subscribe((m) => {
      if (touchesCanvas(m)) l.poke();
    });
    return () => {
      off();
      l.stop();
    };
  }, [subscribe, on]);
  const reload = useCallback(() => loader.current?.poke(), []);
  return { figures, why, reload };
}
export type Figures = ReturnType<typeof useFigures>;
