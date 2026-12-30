import { useEffect, useRef } from "react";
import type { RateLimit } from "../../../src/core/wire.ts";
import type { Subscribe } from "../shared";
import { ROLE_COLOR } from "./colors";
import { Director } from "./director";
import { OfficeScene } from "./office_scene";

/** The 3D office, filling its container. Raw SSE messages (not the merged transcript: `tool_use`
 *  replaces a live line in place there) flow through the Director; the Stage animates the cues. */
export default function Office(p: { subscribe: Subscribe; rate: RateLimit | null }) {
  const mount = useRef<HTMLDivElement>(null);
  const stage = useRef<OfficeScene | null>(null);

  useEffect(() => {
    const el = mount.current;
    if (!el) return;
    const s = new OfficeScene(el, matchMedia("(prefers-reduced-motion: reduce)").matches);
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
    // the dark theme sees the same office in the evening: the page's `data-theme` is passed on when it changes
    const dusk = () => s.setDusk(document.documentElement.dataset.theme === "dark");
    dusk();
    const theme = new MutationObserver(dusk);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      clearInterval(quiet);
      unsubscribe();
      ro.disconnect();
      theme.disconnect();
      s.dispose();
      stage.current = null;
    };
  }, [p.subscribe]);

  useEffect(() => stage.current?.setQuotaHit(p.rate?.status === "rejected"), [p.rate]);

  return <div className="office-canvas" ref={mount} />;
}
