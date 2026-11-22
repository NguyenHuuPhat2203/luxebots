import type { Icon } from "./director";

/** Marker above a head: Lucide glyph (public/assets/icons) in a status colour from the page's CSS variables. */
const ICON: Record<Icon, { file: string; css: string }> = {
  wait: { file: "hand", css: "--accent-ink" }, // the figure holds a gate paper for the human
  error: { file: "x", css: "--danger" },
  think: { file: "ellipsis", css: "--muted" },
  done: { file: "check", css: "--success" },
};
const svgs = new Map<string, Promise<string>>();
const svg = (file: string) => {
  let p = svgs.get(file);
  if (!p) {
    p = fetch(`/assets/icons/${file}.svg`).then((r) => r.text());
    svgs.set(file, p);
  }
  return p;
};
const css = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** Paint `icon` onto a square canvas: round plate in the surface colour, ring and glyph in the status colour.
 *  Colours are read now, so a theme switch shows from the next change on. */
export async function drawIcon(c: HTMLCanvasElement, icon: Icon) {
  const { file, css: v } = ICON[icon],
    col = css(v) || "#c9a45a";
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent((await svg(file)).replace(/currentColor/g, col))}`;
  await img.decode();
  const n = c.width,
    // biome-ignore lint/style/noNonNullAssertion: a canvas that has no other context always gives a 2d one
    ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, n, n);
  ctx.fillStyle = css("--surface") || "#14151a";
  ctx.strokeStyle = col;
  ctx.lineWidth = n / 20;
  ctx.beginPath();
  ctx.arc(n / 2, n / 2, n / 2 - n / 16, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.drawImage(img, n * 0.22, n * 0.22, n * 0.56, n * 0.56);
}
