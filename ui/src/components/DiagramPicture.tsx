import type { ReactNode } from "react";
import { useDrawn } from "../mermaid.ts";

export default function DiagramPicture({ url }: { url: string }): ReactNode {
  const { src } = useDrawn(url);
  return src ? <img src={src} alt="" /> : <i className="chart-wait" />;
}
