import { type ReactNode, useEffect, useRef } from "react";
import type { RateLimit } from "../../../src/core/wire.ts";
import type { Subscribe } from "../shared.ts";
import { ROLE_COLOR } from "./colors.ts";
import { Director } from "./director.ts";
import { OfficeScene } from "./office_scene.ts";

type OfficeProps = { subscribe: Subscribe; rateLimit: RateLimit | null };

type OpenOffice = { readonly scene: OfficeScene; readonly close: () => void };

const QUIET_CHECK_MS = 1000;

function openOffice(container: HTMLElement, subscribe: Subscribe): OpenOffice {
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const scene = new OfficeScene(container, { reducedMotion });
  const director = new Director();
  director.seat(Object.keys(ROLE_COLOR));
  const unsubscribe = subscribe((message) => scene.dispatch(director.direct([message])));
  const quietCheck = setInterval(() => {
    const cues = director.tick();
    if (cues.length) scene.dispatch(cues);
  }, QUIET_CHECK_MS);
  const resizing = new ResizeObserver(() => scene.resize());
  resizing.observe(container);
  const followTheme = (): void => scene.setDusk(document.documentElement.dataset.theme === "dark");
  followTheme();
  const themeWatch = new MutationObserver(followTheme);
  themeWatch.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  const close = (): void => {
    clearInterval(quietCheck);
    unsubscribe();
    resizing.disconnect();
    themeWatch.disconnect();
    scene.dispose();
  };
  return { scene, close };
}

export default function Office({ subscribe, rateLimit }: OfficeProps): ReactNode {
  const mount = useRef<HTMLDivElement>(null);
  const scene = useRef<OfficeScene | null>(null);

  useEffect(() => {
    const container = mount.current;
    if (!container) return;
    const office = openOffice(container, subscribe);
    scene.current = office.scene;
    return (): void => {
      office.close();
      scene.current = null;
    };
  }, [subscribe]);

  useEffect(() => scene.current?.setQuotaHit(rateLimit?.status === "rejected"), [rateLimit]);

  return <div className="office-canvas" ref={mount} />;
}
