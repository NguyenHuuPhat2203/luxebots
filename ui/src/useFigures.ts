import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CanvasBody, FigureVersion } from "../../src/core/wire.ts";
import { request } from "./api.ts";
import { touchesCanvas } from "./canvas_view.ts";
import { Loader } from "./change_view.ts";
import type { Subscribe } from "./shared.tsx";

export type Figures = { figures: FigureVersion[] | null; why: string; reload: () => void };

async function askFigures(): Promise<FigureVersion[]> {
  const reply = await request<CanvasBody>("/api/canvas");
  if (!reply.ok) throw new Error(reply.error);
  return reply.body.figures;
}

export function useFigures(subscribe: Subscribe, isEnabled: boolean): Figures {
  const [figures, setFigures] = useState<FigureVersion[] | null>(null);
  const [why, setWhy] = useState("");
  const loader = useRef<Loader<FigureVersion[]> | null>(null);
  useEffect(() => {
    if (!isEnabled) return;
    const figureLoader = new Loader<FigureVersion[]>(
      askFigures,
      (loaded) => {
        setWhy("");
        setFigures(loaded);
      },
      setWhy,
    );
    loader.current = figureLoader;
    figureLoader.poke();
    const unsubscribe = subscribe((message) => {
      if (touchesCanvas(message)) figureLoader.poke();
    });
    return () => {
      unsubscribe();
      figureLoader.stop();
    };
  }, [subscribe, isEnabled]);
  const reload = useCallback(() => loader.current?.poke(), []);
  return useMemo(() => ({ figures, why, reload }), [figures, why, reload]);
}
