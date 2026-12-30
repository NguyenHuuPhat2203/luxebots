import { type ReactNode, type RefObject, useCallback, useRef, useState } from "react";
import type { ChannelMessage } from "../../../src/core/wire.ts";
import { Path } from "../blocks/Frame.tsx";
import { pageHtml } from "../page_export.ts";
import { resolveRelative } from "../table_page.ts";
import { fileAt, useFileText } from "../useFileText.ts";
import Chart, { useChartSpec } from "./Chart.tsx";
import Icon from "./Icon.tsx";
import Markdown, { Pictures } from "./Markdown.tsx";
import "../styles/data.css";

const DOWNLOAD_URL_LIFETIME_MS = 60_000;

type MarkdownPageProps = {
  chat: string;
  file: string;
  views: ReactNode;
  subscribe: (listener: (message: ChannelMessage) => void) => () => void;
};

function download(html: string, name: string): void {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  link.download = `${name}.html`;
  link.click();
  setTimeout((): void => URL.revokeObjectURL(link.href), DOWNLOAD_URL_LIFETIME_MS);
}

type PageSaver = { isSaving: boolean; failure: string; save: () => Promise<void> };

function usePageSaver(page: RefObject<HTMLDivElement | null>, file: string): PageSaver {
  const [isSaving, setIsSaving] = useState(false);
  const [failure, setFailure] = useState("");
  const save = async (): Promise<void> => {
    if (!page.current) return;
    setIsSaving(true);
    setFailure("");
    const name = file.slice(file.lastIndexOf("/") + 1).replace(/\.\w+$/, "");
    try {
      download(await pageHtml(page.current, name), name);
    } catch {
      setFailure("The page could not be saved: one of its pictures did not load.");
    } finally {
      setIsSaving(false);
    }
  };
  return { isSaving, failure, save };
}

export default function MarkdownPage({
  chat,
  file,
  views,
  subscribe,
}: MarkdownPageProps): ReactNode {
  const { text, why } = useFileText(chat, file, subscribe);
  const page = useRef<HTMLDivElement>(null);
  const { isSaving, failure, save } = usePageSaver(page, file);
  const picture = useCallback(
    (source: string, alt: string): ReactNode => {
      const path = resolveRelative(file, source);
      if (path === null) return null;
      if (/\.plotly\.json$/i.test(path))
        return <PageChart url={fileAt("file", chat, path)} title={alt} />;
      return <img src={fileAt("picture", chat, path)} alt={alt} />;
    },
    [chat, file],
  );
  return (
    <section className="file-tab" aria-label={file}>
      <div className="file-bar">
        <p title={file}>
          <bdi>
            <Path path={file} />
          </bdi>
        </p>
        <button
          type="button"
          title="One HTML file with its pictures in it, to send to somebody or print"
          disabled={text === null || isSaving}
          onClick={(): void => void save()}
        >
          <Icon name="download" />
          Save as web page
        </button>
        {views}
      </div>
      {failure && (
        <p className="file-why" role="alert">
          {failure}
        </p>
      )}
      {text === null ? (
        <p className="work-none file-none" role="status">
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

function PageChart({ url, title }: { url: string; title: string }): ReactNode {
  const { spec, why } = useChartSpec(url, { isFromCanvas: false });
  return (
    <figure className="page-chart" data-chart={url}>
      {spec ? <Chart title={title} spec={spec} /> : <p role="status">{why || "Loading…"}</p>}
      {title && <figcaption>{title}</figcaption>}
    </figure>
  );
}
