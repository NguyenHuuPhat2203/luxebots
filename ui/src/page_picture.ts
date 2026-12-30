import type { Pic } from "./composer.ts";
import type { WebviewElement } from "./useWebview.ts";

const MAX_PICTURE_SIDE_PX = 1600;
const PICTURE_QUALITY = 0.9;
const PAGE_BACKGROUND = "#fff";

export async function pictureOfPage(webview: WebviewElement | null): Promise<Pic> {
  if (!webview) throw new Error("no page");
  const image = new Image();
  image.src = (await webview.capturePage()).toDataURL();
  await image.decode();
  const scale = Math.min(1, MAX_PICTURE_SIDE_PX / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no canvas");
  context.fillStyle = PAGE_BACKGROUND;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL("image/jpeg", PICTURE_QUALITY);
  return { mediaType: "image/jpeg", data: dataUrl.slice(dataUrl.indexOf(",") + 1), name: "page" };
}
