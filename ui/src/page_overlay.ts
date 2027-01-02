import type { Part } from "./page_part_notes.ts";

export type Pointer = {
  pick(id: string): Promise<Part | null>;
  show(numbers: Record<string, number>): Promise<string[]>;
  stop(): void;
};

type Mark = { element: Element; dot: HTMLElement; ring: HTMLElement };
type PointerWindow = { __luxebots?: Pointer };

class PageOverlay {
  private readonly host: HTMLDivElement;
  private readonly root: ShadowRoot;
  private readonly outline: HTMLElement;
  private readonly marks: Map<string, Mark>;
  private hovered: Element | null;
  private settle: ((part: Part | null) => void) | null;
  private pickId: string;
  private hasPickedThisPress: boolean;

  constructor() {
    this.host = document.createElement("div");
    this.host.popover = "manual";
    this.host.style.cssText =
      "all:initial;position:fixed;inset:0;width:100vw;height:100vh;border:0;padding:0;margin:0;background:none;overflow:hidden;pointer-events:none;z-index:2147483647";
    this.root = this.host.attachShadow({ mode: "closed" });
    this.outline = this.addBox("border:2px solid #ffcb47;background:#ffcb4733;border-radius:4px");
    this.marks = new Map();
    this.hovered = null;
    this.settle = null;
    this.pickId = "";
    this.hasPickedThisPress = false;
    this.listen();
  }

  pointer(): Pointer {
    return {
      pick: (id: string): Promise<Part | null> => this.pick(id),
      show: (numbers: Record<string, number>): Promise<string[]> => this.show(numbers),
      stop: (): void => this.end(null),
    };
  }

  private addBox(css: string): HTMLDivElement {
    const box = document.createElement("div");
    box.style.cssText = `position:fixed;box-sizing:border-box;display:none;${css}`;
    this.root.append(box);
    return box;
  }

  private isInView(area: DOMRect): boolean {
    return (
      area.width > 0 &&
      area.bottom > 0 &&
      area.right > 0 &&
      area.top < innerHeight &&
      area.left < innerWidth
    );
  }

  private place(box: HTMLElement, area: DOMRect | null): void {
    box.style.display = area ? "block" : "none";
    if (area)
      Object.assign(box.style, {
        left: `${area.left}px`,
        top: `${area.top}px`,
        width: `${area.width}px`,
        height: `${area.height}px`,
      });
  }

  private draw(): void {
    const hovered = this.settle && this.hovered?.isConnected ? this.hovered : null;
    this.place(this.outline, hovered?.getBoundingClientRect() ?? null);
    for (const mark of this.marks.values()) this.drawMark(mark);
    if (this.settle || this.marks.size > 0) requestAnimationFrame(() => this.draw());
    else this.host.remove();
  }

  private drawMark({ element, dot, ring }: Mark): void {
    const area = element.isConnected ? element.getBoundingClientRect() : null;
    const seen = area && this.isInView(area) ? area : null;
    this.place(ring, seen);
    dot.style.display = seen ? "block" : "none";
    dot.style.left = `${Math.max(0, (seen?.left ?? 0) - 20)}px`;
    dot.style.top = `${Math.max(0, (seen?.top ?? 0) - 20)}px`;
  }

  private wake(): void {
    if (!this.host.isConnected) {
      document.documentElement.append(this.host);
      requestAnimationFrame(() => this.draw());
    } else this.host.hidePopover();
    this.host.showPopover();
  }

  private isUnique(selector: string): boolean {
    return document.querySelectorAll(selector).length === 1;
  }

  private stepOf(element: Element): string {
    const classes = Array.from(element.classList)
      .slice(0, 2)
      .map((name) => `.${CSS.escape(name)}`);
    const step = element.localName + classes.join("");
    const siblings = Array.from(element.parentElement?.children ?? []);
    if (siblings.filter((sibling) => sibling.matches(step)).length <= 1) return step;
    return `${step}:nth-child(${siblings.indexOf(element) + 1})`;
  }

  private selectorOf(target: Element): string {
    const steps: string[] = [];
    for (let element: Element | null = target; element; element = element.parentElement) {
      if (element.id && this.isUnique(`#${CSS.escape(element.id)}`)) {
        steps.unshift(`#${CSS.escape(element.id)}`);
        break;
      }
      steps.unshift(this.stepOf(element));
      if (this.isUnique(steps.join(" > "))) break;
    }
    return steps.join(" > ");
  }

  private partOf(element: Element): Part {
    const area = element.getBoundingClientRect();
    const spoken =
      element.getAttribute("aria-label") ||
      element.getAttribute("alt") ||
      element.getAttribute("placeholder") ||
      String(Reflect.get(element, "innerText") ?? "");
    const words = spoken.replace(/\s+/g, " ").trim();
    const short = words.length > 60 ? `${words.slice(0, 60)}…` : words;
    const openingTag = (element.cloneNode(false) as Element).outerHTML.replace(/<\/[^<>]*>$/, "");
    return {
      what: element.localName + (short ? ` "${short}"` : ""),
      selector: this.selectorOf(element).slice(0, 300),
      html: openingTag.slice(0, 300),
      width: Math.round(area.width),
      height: Math.round(area.height),
      url: location.href,
    };
  }

  private end(part: Part | null): void {
    const settle = this.settle;
    this.settle = null;
    settle?.(part);
  }

  private elementUnder(event: Event): Element | null {
    const target = event.composedPath()[0];
    return target instanceof Element ? target : null;
  }

  private listen(): void {
    addEventListener(
      "pointermove",
      (event: Event) => {
        if (this.settle) this.hovered = this.elementUnder(event);
      },
      true,
    );
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick"])
      addEventListener(type, (event: Event) => this.press(type, event), true);
    addEventListener("keydown", (event: KeyboardEvent) => this.pressKey(event), true);
  }

  private press(type: string, event: Event): void {
    if (type === "pointerdown") this.hasPickedThisPress = this.settle !== null;
    if (!this.hasPickedThisPress && !this.settle) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const element = this.elementUnder(event);
    const isPick = type === "pointerup" && (event as PointerEvent).button === 0;
    if (!isPick || !this.settle || !element) return;
    this.mark(element);
    this.end(this.partOf(element));
  }

  private mark(element: Element): void {
    const ring = this.addBox("border:2px solid #ffcb47;border-radius:4px");
    const dot = this.addBox(
      "width:24px;height:24px;border-radius:50%;background:#ffcb47;color:#2a1e00;font:700 13px/24px sans-serif;text-align:center;box-shadow:0 0 0 2px #2a1e00",
    );
    this.marks.set(this.pickId, { element, dot, ring });
  }

  private pressKey(event: KeyboardEvent): void {
    this.hasPickedThisPress = false;
    if (!this.settle || event.key !== "Escape") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.end(null);
  }

  private pick(id: string): Promise<Part | null> {
    this.end(null);
    this.pickId = id;
    this.wake();
    return new Promise((resolve) => {
      this.settle = resolve;
    });
  }

  private show(numbers: Record<string, number>): Promise<string[]> {
    for (const [id, { dot, ring }] of this.marks) {
      if (id in numbers) dot.textContent = String(numbers[id]);
      else {
        dot.remove();
        ring.remove();
        this.marks.delete(id);
      }
    }
    const inView = [...this.marks].filter(
      ([, { element }]) => element.isConnected && this.isInView(element.getBoundingClientRect()),
    );
    this.hovered = null;
    const seen = inView.map(([id]) => id);
    return new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(seen))),
    );
  }
}

export const overlay: () => void = Object.assign(
  (): void => {
    const page = window as unknown as PointerWindow;
    page.__luxebots ||= new PageOverlay().pointer();
  },
  {
    toString: (): string => `() => { window.__luxebots ||= new (${PageOverlay})().pointer(); }`,
  },
);
