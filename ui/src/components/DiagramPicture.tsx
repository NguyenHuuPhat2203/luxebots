import { useDrawn } from "../mermaid.ts";

/** A diagram of the Canvas as a picture, for a tile or the chat; until it is drawn, or when it cannot be, nothing. */
export default function DiagramPicture({ url }: { url: string }) {
  const { src } = useDrawn(url);
  return src ? <img src={src} alt="" /> : <i className="chart-wait" />;
}
