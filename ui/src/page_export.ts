// A page of the app made one HTML file that needs nothing else: its charts and pictures inside it.
import { pictureOf, specAt } from "./plotly.ts";

const STYLE = `body{margin:0;background:#fff;color:#1d1a16;font:16px/1.65 system-ui,sans-serif}
main{max-width:860px;margin:0 auto;padding:48px 24px}
h1,h2,h3,h4{line-height:1.3;margin:1.6em 0 .5em}h1{margin-top:0}
img{display:block;max-width:100%;height:auto;margin:20px auto 8px}
figure{margin:24px 0;break-inside:avoid}figcaption{color:#6b645a;font-size:14px;text-align:center}
table{border-collapse:collapse;margin:16px 0;font-size:15px}th,td{padding:6px 12px;border-bottom:1px solid #ddd6ca;text-align:left}
pre{overflow-x:auto;padding:12px 14px;border-radius:8px;background:#f5f2ec;font-size:13.5px}
code{font-family:ui-monospace,Consolas,monospace;font-size:.92em}
blockquote{margin:16px 0;padding-left:16px;border-left:3px solid #ddd6ca;color:#57514a}a{color:#7a5600}`;

const escaped = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

async function dataUrl(src: string): Promise<string> {
  const r = await fetch(src);
  if (!r.ok) throw new Error(src);
  const bytes = await r.blob();
  return new Promise((done, fail) => {
    const read = new FileReader();
    read.onload = () => done(String(read.result));
    read.onerror = () => fail(read.error);
    read.readAsDataURL(bytes);
  });
}

/** What `root` shows as a document of its own; throws when one of its pictures cannot be had. */
export async function pageHtml(root: HTMLElement, title: string): Promise<string> {
  const copy = root.cloneNode(true) as HTMLElement;
  for (const el of Array.from(copy.querySelectorAll<HTMLElement>("[data-chart]"))) {
    const img = document.createElement("img");
    img.src = await pictureOf(await specAt(el.dataset.chart as string, false));
    img.alt = el.querySelector("figcaption")?.textContent ?? "";
    el.replaceChildren(img, ...Array.from(el.querySelectorAll("figcaption")));
    delete el.dataset.chart;
  }
  for (const img of Array.from(copy.querySelectorAll("img")))
    if (!img.src.startsWith("data:")) img.src = await dataUrl(img.src);
  for (const bar of Array.from(copy.querySelectorAll(".md-code-bar"))) bar.remove();
  for (const b of Array.from(copy.querySelectorAll("button")))
    b.replaceWith(...Array.from(b.childNodes)); // a file's name is a button here
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escaped(title)}</title>
<style>${STYLE}</style></head><body><main>${copy.innerHTML}</main></body></html>
`;
}
