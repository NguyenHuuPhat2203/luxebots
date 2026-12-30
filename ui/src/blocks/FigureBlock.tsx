import { argsOfBlock, type ToolBlock } from "../blocks.ts";
import { shownBy } from "../canvas_view.ts";
import { ChartPicture } from "../components/Chart.tsx";
import DiagramPicture from "../components/DiagramPicture.tsx";
import Icon from "../components/Icon.tsx";
import { Err, Plain, useOpenFigure } from "./Frame";

/** A figure the agent put on the Canvas: the picture itself with its title (a page or a PDF: the title alone); a click
 *  opens it there, or in a tab of its own where the page has no Canvas. */
export default function Figure({ b }: { b: ToolBlock }) {
  const open = useOpenFigure();
  const title = String(argsOfBlock(b).title ?? "");
  const text = b.result?.text ?? "";
  const url = shownBy(text);
  if (url === null)
    return (
      <Plain state={b.result ? "failed" : b.state} head={`Figure: ${title}`}>
        {text && <Err id={b.key} text={text} />}
      </Plain>
    );
  const face = (
    <>
      {url.endsWith(".json") ? (
        <ChartPicture url={url} />
      ) : url.endsWith(".mmd") ? (
        <DiagramPicture url={url} />
      ) : (
        !/\.(pdf|html)$/.test(url) && <img src={url} alt="" />
      )}
      <span>
        <Icon name={url.endsWith(".json") ? "chart-line" : "image"} />
        {title}
      </span>
    </>
  );
  if (!open)
    return (
      <a className="fig" href={url} target="_blank" rel="noreferrer">
        {face}
      </a>
    );
  return (
    <button type="button" className="fig" title="Open it" onClick={() => open(url, title)}>
      {face}
    </button>
  );
}
