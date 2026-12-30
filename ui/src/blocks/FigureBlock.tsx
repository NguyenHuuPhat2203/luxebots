import type { ReactNode } from "react";
import { argsOfBlock, type ToolBlock } from "../blocks.ts";
import { shownBy } from "../canvas_view.ts";
import { ChartPicture } from "../components/Chart.tsx";
import DiagramPicture from "../components/DiagramPicture.tsx";
import Icon from "../components/Icon.tsx";
import { ErrorLines, Plain } from "./Frame.tsx";
import { useOpenFigure } from "./openers.ts";

function Picture({ url }: { url: string }): ReactNode {
  if (url.endsWith(".json")) return <ChartPicture url={url} />;
  if (url.endsWith(".mmd")) return <DiagramPicture url={url} />;
  return !/\.(pdf|html)$/.test(url) && <img src={url} alt="" />;
}

export default function Figure({ b: block }: { b: ToolBlock }): ReactNode {
  const openFigure = useOpenFigure();
  const title = String(argsOfBlock(block).title ?? "");
  const text = block.result?.text ?? "";
  const url = shownBy(text);
  if (url === null)
    return (
      <Plain state={block.result ? "failed" : block.state} head={`Figure: ${title}`}>
        {text && <ErrorLines id={block.key} text={text} />}
      </Plain>
    );
  const face = (
    <>
      <Picture url={url} />
      <span>
        <Icon name={url.endsWith(".json") ? "chart-line" : "image"} />
        {title}
      </span>
    </>
  );
  if (!openFigure)
    return (
      <a className="figure-block" href={url} target="_blank" rel="noreferrer">
        {face}
      </a>
    );
  return (
    <button
      type="button"
      className="figure-block"
      title="Open it"
      onClick={(): void => openFigure(url, title)}
    >
      {face}
    </button>
  );
}
