import {
  createContext,
  Fragment,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useOpenFile, useRel } from "../blocks/Frame.tsx";
import { fileRef } from "../file_tree.ts";
import Icon from "./Icon";
import { withPages } from "../pdf_citations.ts";
import { type MarkdownBlock, type Inline, linkHost, parseMarkdown, SAFE_HREF } from "../markdown";

/* The tree has no ids and never reorders under the reader: a node's place is its key. */

/** Draws a picture the text names, or null when it will not. Where nothing does (a chat), a picture is a link or its words:
 *  one from the web would tell its server that the text was read. */
const PictureOf = createContext<((src: string, alt: string) => ReactNode) | null>(null);
export const Pictures = PictureOf.Provider;

/** Shows a page of the PDF the text is about, and the first of `near` that stands on it. */
type ShowPage = (page: number, near: string[]) => void;
const PageOf = createContext<ShowPage | null>(null);

function PageLink({ page, near, v }: { page: number; near: string[]; v: string }) {
  const show = useContext(PageOf);
  return (
    <button
      type="button"
      className="md-page"
      title={`Show page ${page}`}
      onClick={() => show?.(page, near)}
    >
      {v}
    </button>
  );
}

function Picture({ src, alt }: { src: string; alt: string }): ReactNode {
  const drawn = useContext(PictureOf)?.(src, alt);
  if (drawn) return drawn;
  if (!SAFE_HREF.test(src)) return alt;
  return (
    <a href={src} target="_blank" rel="noreferrer">
      {alt || src}
    </a>
  );
}

function Inlines(p: { nodes: Inline[] }): ReactNode {
  return p.nodes.map((n, i) => {
    switch (n.t) {
      case "text":
        // biome-ignore lint/suspicious/noArrayIndexKey: see above
        return <span key={i}>{n.v}</span>;
      case "code":
        // biome-ignore lint/suspicious/noArrayIndexKey: see above
        return <Code key={i} v={n.v} />;
      case "link": {
        const host = linkHost(n.href, n.c);
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: see above
          <Fragment key={i}>
            <a href={n.href} target="_blank" rel="noreferrer">
              <Inlines nodes={n.c} />
            </a>
            {host && <span className="md-host"> ({host})</span>}
          </Fragment>
        );
      }
      case "page":
        // biome-ignore lint/suspicious/noArrayIndexKey: see above
        return <PageLink key={i} page={n.page} near={n.near} v={n.v} />;
      case "image":
        // biome-ignore lint/suspicious/noArrayIndexKey: see above
        return <Picture key={i} src={n.src} alt={n.alt} />;
      default: {
        const Tag = n.t === "strong" ? "strong" : n.t === "em" ? "em" : "del";
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: see above
          <Tag key={i}>
            <Inlines nodes={n.c} />
          </Tag>
        );
      }
    }
  });
}

/** Words in code marks; those that name a file of the repo, with its folder or a line, open it in the Files pane. */
function Code({ v }: { v: string }) {
  const open = useOpenFile();
  const at = fileRef(useRel()(v));
  if (!open || !at) return <code>{v}</code>;
  return (
    <button type="button" className="md-file" title="Open the file" onClick={() => open(at)}>
      <code>{v}</code>
    </button>
  );
}

/** A fenced block: its text as written, in mono, with a Copy button. */
function CodeBlock(p: { lang: string; v: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = () => {
    navigator.clipboard
      ?.writeText(p.v)
      .then(() => {
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => {}); // the browser refused (no permission, insecure page): the label stays "Copy"
  };
  return (
    <div className="md-code">
      <div className="md-code-bar">
        <span>{p.lang}</span>
        <button type="button" className="ghost" onClick={copy}>
          <Icon name="copy" />
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre>
        <code>{p.v}</code>
      </pre>
    </div>
  );
}

function Blocks(p: { blocks: MarkdownBlock[] }): ReactNode {
  return p.blocks.map((b, i) => {
    const key = i;
    switch (b.t) {
      case "heading": {
        const Tag = `h${b.level}` as "h1";
        return (
          <Tag key={key}>
            <Inlines nodes={b.c} />
          </Tag>
        );
      }
      case "p":
        // a picture on a line of its own is no text: a chart may stand there, which no paragraph can hold
        if (b.c.length === 1 && b.c[0].t === "image")
          return (
            <div key={key}>
              <Inlines nodes={b.c} />
            </div>
          );
        return (
          <p key={key}>
            <Inlines nodes={b.c} />
          </p>
        );
      case "hr":
        return <hr key={key} />;
      case "code":
        return <CodeBlock key={key} lang={b.lang} v={b.v} />;
      case "quote":
        return (
          <blockquote key={key}>
            <Blocks blocks={b.blocks} />
          </blockquote>
        );
      case "list": {
        const Tag = b.ordered ? "ol" : "ul";
        return (
          <Tag key={key} start={b.ordered && b.start !== 1 ? b.start : undefined}>
            {b.items.map((it, j) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: see above
              <li key={j} className={it.check === null ? undefined : "task"}>
                {it.check !== null && (
                  <input
                    type="checkbox"
                    checked={it.check}
                    disabled
                    aria-label={it.check ? "done" : "to do"}
                  />
                )}
                <Inlines nodes={it.c} />
                <Blocks blocks={it.blocks} />
              </li>
            ))}
          </Tag>
        );
      }
      default:
        return (
          <div key={key} className="md-table">
            <table>
              <thead>
                <tr>
                  {b.head.map((c, j) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: see above
                    <th key={j} style={{ textAlign: b.align[j] ?? undefined }}>
                      <Inlines nodes={c} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((r, j) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: see above
                  <tr key={j}>
                    {r.map((c, k) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: see above
                      <td key={k} style={{ textAlign: b.align[k] ?? undefined }}>
                        <Inlines nodes={c} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
    }
  });
}

/** An agent's prose as Markdown: React elements only, links open in a new tab, code blocks copy. `pdf`: it is about a PDF of
 *  so many pages, and the ones it names can be shown. */
export default function Markdown(p: { text: string; pdf?: { pages: number; show: ShowPage } }) {
  const blocks = parseMarkdown(p.text);
  return (
    <PageOf value={p.pdf?.show ?? null}>
      <div className="md">
        <Blocks blocks={p.pdf ? withPages(blocks, p.pdf.pages) : blocks} />
      </div>
    </PageOf>
  );
}
