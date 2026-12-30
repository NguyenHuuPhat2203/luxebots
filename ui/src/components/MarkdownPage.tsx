import { type ReactNode, useCallback, useRef, useState } from "react";
import type { ChannelMessage } from "../../../src/core/wire.ts";
import { Path } from "../blocks/Frame.tsx";
import { pageHtml } from "../page_export.ts";
import { beside } from "../table_page.ts";
import { fileAt, useFileText } from "../useFileText.ts";
import Chart, { useSpec } from "./Chart.tsx";
import Icon from "./Icon.tsx";
import Markdown, { Pictures } from "./Markdown.tsx";
import "../styles/data.css";

/** A Markdown file as a page to read: its pictures and its charts (`![…](x.plotly.json)`) are the repo's own, drawn in their
 *  place; one from the web is a link. It can be saved as one HTML file that needs nothing else, for somebody without the repo. */
export default function MarkdownPage(p: {
  chat: string;
  file: string;
  /** the switch to the file's text */
  views: ReactNode;
  subscribe: (fn: (m: ChannelMessage) => void) => () => void;
}) {
  const { chat, file } = p;
  const { text, why } = useFileText(chat, file, p.subscribe);
  const page = useRef<HTMLDivElement>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState("");
  const picture = useCallback(
    (src: string, alt: string) => {
      const at = beside(file, src);
      if (at === null) return null;
      if (/\.plotly\.json$/i.test(at))
        return <PageChart url={fileAt("file", chat, at)} title={alt} />;
      return <img src={fileAt("picture", chat, at)} alt={alt} />;
    },
    [chat, file],
  );
  const save = async () => {
    if (!page.current) return;
    setSaving(true);
    setFailed("");
    const name = file.slice(file.lastIndexOf("/") + 1).replace(/\.\w+$/, "");
    try {
      const html = await pageHtml(page.current, name);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([html], { type: "text/html" }));
      a.download = `${name}.html`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000); // the browser is done with it by then
    } catch {
      setFailed("The page could not be saved: one of its pictures did not load.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="file-tab" aria-label={file}>
      <div className="fl-bar">
        <p title={file}>
          <bdi>
            <Path path={file} />
          </bdi>
        </p>
        <button
          type="button"
          title="One HTML file with its pictures in it, to send to somebody or print"
          disabled={text === null || saving}
          onClick={() => void save()}
        >
          <Icon name="download" />
          Save as web page
        </button>
        {p.views}
      </div>
      {failed && (
        <p className="fl-why" role="alert">
          {failed}
        </p>
      )}
      {text === null ? (
        <p className="work-none fl-none" role="status">
          {why || "Loading…"}
        </p>
      ) : (
        <div className="page">
          <div ref={page}>
            <Pictures value={picture}>
              <Markdown text={text} />
            </Pictures>
          </div>
        </div>
      )}
    </section>
  );
}

/** A chart of the repo in its place on the page. */
function PageChart({ url, title }: { url: string; title: string }) {
  const { spec, why } = useSpec(url, false);
  return (
    <figure className="page-chart" data-chart={url}>
      {spec ? <Chart title={title} spec={spec} /> : <p role="status">{why || "Loading…"}</p>}
      {title && <figcaption>{title}</figcaption>}
    </figure>
  );
}
