import { createContext, Fragment, memo, type ReactNode, useContext, useMemo } from "react";
import { useOpenFile, useRel } from "../blocks/openers.ts";
import { fileRef } from "../file_tree.ts";
import {
  type Inline,
  linkHost,
  type ListItem,
  type MarkdownBlock,
  parseMarkdown,
  SAFE_HREF,
} from "../markdown.ts";
import { withPages } from "../pdf_citations.ts";
import { useCopyFeedback } from "../useCopyFeedback.ts";
import Icon from "./Icon.tsx";
import NumberSourceButton from "./NumberSourceButton.tsx";

type PictureRenderer = (source: string, alt: string) => ReactNode;
const PictureContext = createContext<PictureRenderer | null>(null);
export const Pictures: typeof PictureContext.Provider = PictureContext.Provider;

type PageShower = (page: number, near: string[]) => void;
const PageContext = createContext<PageShower | null>(null);

type PageLinkProps = { page: number; near: string[]; text: string };

function PageLink({ page, near, text }: PageLinkProps): ReactNode {
  const show = useContext(PageContext);
  return (
    <button
      type="button"
      className="markdown-page"
      title={`Show page ${page}`}
      onClick={(): void => show?.(page, near)}
    >
      {text}
    </button>
  );
}

type PictureProps = { source: string; alt: string };

function Picture({ source, alt }: PictureProps): ReactNode {
  const drawn = useContext(PictureContext)?.(source, alt);
  if (drawn) return drawn;
  if (!SAFE_HREF.test(source)) return alt;
  return (
    <a href={source} target="_blank" rel="noreferrer">
      {alt || source}
    </a>
  );
}

type LinkedTextProps = { node: Extract<Inline, { type: "link" }> };

function LinkedText({ node }: LinkedTextProps): ReactNode {
  const host = linkHost(node.href, node.children);
  return (
    <Fragment>
      <a href={node.href} target="_blank" rel="noreferrer">
        <Inlines nodes={node.children} />
      </a>
      {host && <span className="markdown-host"> ({host})</span>}
    </Fragment>
  );
}

function InlineNode({ node }: { node: Inline }): ReactNode {
  switch (node.type) {
    case "text":
      return <span>{node.text}</span>;
    case "code":
      return <Code text={node.text} />;
    case "link":
      return <LinkedText node={node} />;
    case "source":
      return <NumberSourceButton source={node.source} value={node.text} />;
    case "page":
      return <PageLink page={node.page} near={node.near} text={node.text} />;
    case "image":
      return <Picture source={node.src} alt={node.alt} />;
    default: {
      const Tag = node.type;
      return (
        <Tag>
          <Inlines nodes={node.children} />
        </Tag>
      );
    }
  }
}

function Inlines({ nodes }: { nodes: Inline[] }): ReactNode {
  return nodes.map(
    (node: Inline, index: number): ReactNode => <InlineNode key={index} node={node} />,
  );
}

function Code({ text }: { text: string }): ReactNode {
  const open = useOpenFile();
  const reference = fileRef(useRel()(text));
  if (!open || !reference) return <code>{text}</code>;
  return (
    <button
      type="button"
      className="markdown-file"
      title="Open the file"
      onClick={(): void => open(reference)}
    >
      <code>{text}</code>
    </button>
  );
}

type CodeBlockProps = { language: string; text: string };

function CodeBlock({ language, text }: CodeBlockProps): ReactNode {
  const { isCopied, copy } = useCopyFeedback();
  return (
    <div className="markdown-code">
      <div className="markdown-code-bar">
        <span>{language}</span>
        <button type="button" className="ghost" onClick={(): void => copy(text)}>
          <Icon name="copy" />
          {isCopied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre>
        <code>{text}</code>
      </pre>
    </div>
  );
}

function ListEntry({ entry }: { entry: ListItem }): ReactNode {
  return (
    <li className={entry.check === null ? undefined : "task"}>
      {entry.check !== null && (
        <input
          type="checkbox"
          checked={entry.check}
          disabled
          aria-label={entry.check ? "done" : "to do"}
        />
      )}
      <Inlines nodes={entry.children} />
      <Blocks blocks={entry.blocks} />
    </li>
  );
}

type ListBlockProps = { list: Extract<MarkdownBlock, { type: "list" }> };

function ListBlock({ list }: ListBlockProps): ReactNode {
  const Tag = list.ordered ? "ol" : "ul";
  return (
    <Tag start={list.ordered && list.start !== 1 ? list.start : undefined}>
      {list.items.map(
        (entry: ListItem, index: number): ReactNode => (
          <ListEntry key={index} entry={entry} />
        ),
      )}
    </Tag>
  );
}

type TableBlockProps = { table: Extract<MarkdownBlock, { type: "table" }> };
type TableRowProps = {
  cells: Inline[][];
  align: TableBlockProps["table"]["align"];
  Cell: "th" | "td";
};

function TableRow({ cells, align, Cell }: TableRowProps): ReactNode {
  return (
    <tr>
      {cells.map(
        (nodes: Inline[], column: number): ReactNode => (
          <Cell key={column} style={{ textAlign: align[column] ?? undefined }}>
            <Inlines nodes={nodes} />
          </Cell>
        ),
      )}
    </tr>
  );
}

function TableBlock({ table }: TableBlockProps): ReactNode {
  return (
    <div className="markdown-table">
      <table>
        <thead>
          <TableRow cells={table.head} align={table.align} Cell="th" />
        </thead>
        <tbody>
          {table.rows.map(
            (cells: Inline[][], index: number): ReactNode => (
              <TableRow key={index} cells={cells} align={table.align} Cell="td" />
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}

function Paragraph({ nodes }: { nodes: Inline[] }): ReactNode {
  const isLonePicture = nodes.length === 1 && nodes[0].type === "image";
  const Tag = isLonePicture ? "div" : "p";
  return (
    <Tag>
      <Inlines nodes={nodes} />
    </Tag>
  );
}

function Block({ block }: { block: MarkdownBlock }): ReactNode {
  switch (block.type) {
    case "heading": {
      const Tag = `h${block.level}` as "h1";
      return (
        <Tag>
          <Inlines nodes={block.children} />
        </Tag>
      );
    }
    case "p":
      return <Paragraph nodes={block.children} />;
    case "hr":
      return <hr />;
    case "code":
      return <CodeBlock language={block.lang} text={block.text} />;
    case "quote":
      return (
        <blockquote>
          <Blocks blocks={block.blocks} />
        </blockquote>
      );
    case "list":
      return <ListBlock list={block} />;
    default:
      return <TableBlock table={block} />;
  }
}

function Blocks({ blocks }: { blocks: MarkdownBlock[] }): ReactNode {
  return blocks.map(
    (block: MarkdownBlock, index: number): ReactNode => <Block key={index} block={block} />,
  );
}

type MarkdownProps = { text: string; pdf?: { pages: number; show: PageShower } };

function Markdown({ text, pdf }: MarkdownProps): ReactNode {
  const pages = pdf?.pages;
  const blocks = useMemo((): MarkdownBlock[] => {
    const parsed = parseMarkdown(text);
    return pages === undefined ? parsed : withPages(parsed, pages);
  }, [text, pages]);
  return (
    <PageContext value={pdf?.show ?? null}>
      <div className="markdown">
        <Blocks blocks={blocks} />
      </div>
    </PageContext>
  );
}

const isSameMarkdown = (previous: MarkdownProps, next: MarkdownProps): boolean =>
  previous.text === next.text &&
  previous.pdf?.pages === next.pdf?.pages &&
  previous.pdf?.show === next.pdf?.show;

export default memo(Markdown, isSameMarkdown);
