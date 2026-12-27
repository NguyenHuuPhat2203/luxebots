// What runs inside a page of the Browser pane while the human points at its parts (`BrowserPane.tsx` sends it there).
import type { Part } from "./pointing.ts";

/** What `overlay` leaves in the page as `window.__luxebots`. */
export type Pointer = {
  /** the next part clicked, marked as `id`; null: Esc, or `stop` */
  pick(id: string): Promise<Part | null>;
  /** draws the number of each mark, takes the other marks away -> the ids whose part is in view */
  show(numbers: Record<string, number>): Promise<string[]>;
  stop(): void;
};

/** Runs inside the page (its text is sent there, so it uses nothing of this module): an outline on the part under the mouse,
 *  and a numbered dot on each part that has a note. While it picks, the page gets no click. */
export function overlay(): void {
  const page = window as unknown as { __luxebots?: Pointer };
  if (page.__luxebots) return;
  const host = document.createElement("div");
  host.popover = "manual"; // over an open dialog too
  host.style.cssText =
    "all:initial;position:fixed;inset:0;width:100vw;height:100vh;border:0;padding:0;margin:0;background:none;overflow:hidden;pointer-events:none;z-index:2147483647";
  const root = host.attachShadow({ mode: "closed" });
  const add = (css: string) => {
    const el = document.createElement("div");
    el.style.cssText = `position:fixed;box-sizing:border-box;display:none;${css}`;
    root.append(el);
    return el;
  };
  const outline = add("border:2px solid #ffcb47;background:#ffcb4733;border-radius:4px");
  const marks = new Map<string, { el: Element; dot: HTMLElement; ring: HTMLElement }>();
  let over: Element | null = null;
  let settle: ((part: Part | null) => void) | null = null;
  let id = "";
  let held = false; // this press picked: the click it ends in is not the page's either
  const inView = (r: DOMRect) =>
    r.width > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  const place = (at: HTMLElement, r: DOMRect | null) => {
    at.style.display = r ? "block" : "none";
    if (r)
      Object.assign(at.style, {
        left: `${r.left}px`,
        top: `${r.top}px`,
        width: `${r.width}px`,
        height: `${r.height}px`,
      });
  };
  const draw = () => {
    place(outline, settle && over?.isConnected ? over.getBoundingClientRect() : null);
    for (const { el, dot, ring } of marks.values()) {
      const r = el.isConnected ? el.getBoundingClientRect() : null;
      const seen = r && inView(r) ? r : null;
      place(ring, seen);
      dot.style.display = seen ? "block" : "none";
      dot.style.left = `${Math.max(0, (seen?.left ?? 0) - 20)}px`;
      dot.style.top = `${Math.max(0, (seen?.top ?? 0) - 20)}px`;
    }
    if (settle || marks.size > 0) requestAnimationFrame(draw);
    else host.remove();
  };
  const wake = () => {
    if (!host.isConnected) {
      document.documentElement.append(host);
      requestAnimationFrame(draw);
    } else host.hidePopover();
    host.showPopover(); // again on top of what the page opened since
  };
  const one = (selector: string) => document.querySelectorAll(selector).length === 1;
  const selectorOf = (el: Element) => {
    const parts: string[] = [];
    for (let e: Element | null = el; e; e = e.parentElement) {
      if (e.id && one(`#${CSS.escape(e.id)}`)) {
        parts.unshift(`#${CSS.escape(e.id)}`);
        break;
      }
      const names = Array.from(e.classList)
        .slice(0, 2)
        .map((c) => `.${CSS.escape(c)}`);
      let said = e.localName + names.join("");
      const kids = Array.from(e.parentElement?.children ?? []);
      if (kids.filter((k) => k.matches(said)).length > 1)
        said += `:nth-child(${kids.indexOf(e) + 1})`;
      parts.unshift(said);
      if (one(parts.join(" > "))) break;
    }
    return parts.join(" > ");
  };
  const partOf = (el: Element): Part => {
    const r = el.getBoundingClientRect();
    const named =
      el.getAttribute("aria-label") ||
      el.getAttribute("alt") ||
      el.getAttribute("placeholder") ||
      // biome-ignore lint/performance/useDomNodeTextContent: the words as they show, with a space between two blocks
      (el as HTMLElement).innerText ||
      "";
    const words = named.replace(/\s+/g, " ").trim();
    const short = words.length > 60 ? `${words.slice(0, 60)}…` : words;
    return {
      what: el.localName + (short ? ` "${short}"` : ""),
      selector: selectorOf(el).slice(0, 300),
      html: (el.cloneNode(false) as Element).outerHTML.replace(/<\/[^<>]*>$/, "").slice(0, 300),
      w: Math.round(r.width),
      h: Math.round(r.height),
      url: location.href,
    };
  };
  const end = (part: Part | null) => {
    const done = settle;
    settle = null;
    done?.(part);
  };
  const under = (e: Event) => {
    const el = e.composedPath()[0];
    return el instanceof Element ? el : null;
  };
  addEventListener(
    "pointermove",
    (e) => {
      if (settle) over = under(e);
    },
    true,
  );
  // `pointerup`: a disabled button gets no click
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick"])
    addEventListener(
      type,
      (e) => {
        if (type === "pointerdown") held = settle !== null;
        if (!held && !settle) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        const el = under(e);
        if (type !== "pointerup" || !settle || !el || (e as PointerEvent).button !== 0) return;
        const ring = add("border:2px solid #ffcb47;border-radius:4px");
        const dot = add(
          "width:24px;height:24px;border-radius:50%;background:#ffcb47;color:#2a1e00;font:700 13px/24px sans-serif;text-align:center;box-shadow:0 0 0 2px #2a1e00",
        );
        marks.set(id, { el, dot, ring });
        end(partOf(el));
      },
      true,
    );
  addEventListener(
    "keydown",
    (e) => {
      held = false;
      if (!settle || e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      end(null);
    },
    true,
  );
  page.__luxebots = {
    pick: (as) => {
      end(null);
      id = as;
      wake();
      return new Promise((resolve) => {
        settle = resolve;
      });
    },
    show: (numbers) => {
      for (const [key, { dot, ring }] of marks) {
        if (key in numbers) dot.textContent = String(numbers[key]);
        else {
          dot.remove();
          ring.remove();
          marks.delete(key);
        }
      }
      const seen = [...marks].filter(
        ([, { el }]) => el.isConnected && inView(el.getBoundingClientRect()),
      );
      over = null; // the picture shows the marks, not where the mouse is
      return new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(seen.map(([key]) => key)))),
      );
    },
    stop: () => end(null),
  };
}
