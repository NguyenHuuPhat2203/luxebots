import { argsOfBlock, type Block } from "../blocks.ts";
import { shownBy } from "../canvas.ts";
import Icon from "../components/Icon.tsx";
import { Err, Plain, useOpenFigure } from "./Frame";

/** A figure the agent put on the Canvas: the picture itself with its title (a page or a PDF: the title alone); a click
 *  opens it there. */
export default function Figure({ b }: { b: Block }) {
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
  return (
    <button type="button" className="fig" title="Open it on the Canvas" onClick={() => open(url)}>
      {!/\.(pdf|html)$/.test(url) && <img src={url} alt="" />}
      <span>
        <Icon name="image" />
        {title}
      </span>
    </button>
  );
}
