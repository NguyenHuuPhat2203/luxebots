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

const escaped = (text: string): string =>
  text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);

async function dataUrl(address: string): Promise<string> {
  const response = await fetch(address);
  if (!response.ok) throw new Error(address);
  const bytes = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (): void => resolve(String(reader.result));
    reader.onerror = (): void => reject(reader.error);
    reader.readAsDataURL(bytes);
  });
}

async function replaceChartsWithPictures(page: HTMLElement): Promise<void> {
  for (const chart of Array.from(page.querySelectorAll<HTMLElement>("[data-chart]"))) {
    const picture = document.createElement("img");
    picture.src = await pictureOf(await specAt(chart.dataset.chart ?? "", { isFromCanvas: false }));
    picture.alt = chart.querySelector("figcaption")?.textContent ?? "";
    chart.replaceChildren(picture, ...Array.from(chart.querySelectorAll("figcaption")));
    delete chart.dataset.chart;
  }
}

async function inlinePictures(page: HTMLElement): Promise<void> {
  for (const picture of Array.from(page.querySelectorAll("img")))
    if (!picture.src.startsWith("data:")) picture.src = await dataUrl(picture.src);
}

function removeControls(page: HTMLElement): void {
  for (const bar of Array.from(page.querySelectorAll(".markdown-code-bar"))) bar.remove();
  for (const button of Array.from(page.querySelectorAll("button")))
    button.replaceWith(...Array.from(button.childNodes));
}

export async function pageHtml(root: HTMLElement, title: string): Promise<string> {
  const copy = root.cloneNode(true) as HTMLElement;
  await replaceChartsWithPictures(copy);
  await inlinePictures(copy);
  removeControls(copy);
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escaped(title)}</title>
<style>${STYLE}</style></head><body><main>${copy.innerHTML}</main></body></html>
`;
}
