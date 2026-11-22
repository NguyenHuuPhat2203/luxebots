import { useEffect, useRef } from "react";
import type { RateLimit } from "../../../src/wire.ts";
import type { Msg } from "../types";
import { Director } from "./director";
import { ROLE_COLOR } from "./world";
import { Stage } from "./stage";

export type Subscribe = (fn: (m: Msg) => void) => () => void;

/** The 3D office, filling its container. Raw SSE messages (not the merged transcript: `tool_use`
 *  replaces a live line in place there) flow through the Director; the Stage animates the cues. */
export default function Office(p: { subscribe: Subscribe; rate: RateLimit | null }) {
  const mount = useRef<HTMLDivElement>(null);
  const stage = useRef<Stage | null>(null);

  useEffect(() => {
    const el = mount.current;
    if (!el) return;
    const s = new Stage(el, matchMedia("(prefers-reduced-motion: reduce)").matches);
    stage.current = s;
    const director = new Director();
    director.seat(Object.keys(ROLE_COLOR)); // every desk role, from page load
    const unsubscribe = p.subscribe((m) => s.dispatch(director.direct([m])));
    const quiet = setInterval(() => {
      const cues = director.tick(); // roles that went quiet stand up
      if (cues.length) s.dispatch(cues);
    }, 1000);
    const ro = new ResizeObserver(() => s.resize());
    ro.observe(el);
    return () => {
      clearInterval(quiet);
      unsubscribe();
      ro.disconnect();
      s.dispose();
      stage.current = null;
    };
  }, [p.subscribe]);

  useEffect(() => stage.current?.setQuotaHit(p.rate?.status === "rejected"), [p.rate]);

  return <div className="office-canvas" ref={mount} />;
}
