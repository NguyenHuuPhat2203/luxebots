import { type CSSProperties, type ReactNode, useRef } from "react";
import type { LoadedPdf } from "../pdf_reader.ts";
import type { PageLayout } from "../pdf_pointer.ts";
import type { Mark, PdfQuestionTarget } from "../pdf_words.ts";
import { type Hover, usePdfPointer } from "../usePdfPointer.ts";
import { useSheets } from "../useSheets.ts";
import type { AskedThread } from "../pdf_spots.ts";

type PdfPickerProps = PageLayout & {
  pdf: LoadedPdf;
  first: number;
  last: number;
  takesParagraphs: boolean;
  host: HTMLElement | null;
  style: CSSProperties;
  asked: readonly AskedThread[];
  open: readonly Mark[];
  shown: readonly Mark[];
  onPick: (choice: PdfQuestionTarget, x: number) => void;
  onAway: () => void;
  children: ReactNode;
};

type TintLayerProps = { kind: string; marks: readonly Mark[]; layout: PageLayout };

function TintLayer({ kind, marks, layout }: TintLayerProps): ReactNode {
  const { sizes, tops, pageLeft, scale } = layout;
  return (
    <div className={`pdf-tint ${kind}`}>
      {marks.map(({ page, box }) =>
        sizes[page - 1] ? (
          <i
            key={`${page},${box.x},${box.y}`}
            style={{
              left: pageLeft(sizes[page - 1]) + box.x * scale,
              top: tops[page - 1] + box.y * scale,
              width: box.width * scale,
              height: box.height * scale,
            }}
          />
        ) : null,
      )}
    </div>
  );
}

function rootClass(hover: Hover | null): string {
  if (!hover) return "pdf-all";
  return hover.words ? "pdf-all over-words" : "pdf-all over-part";
}

export default function PdfPicker(props: PdfPickerProps): ReactNode {
  const { pdf, sizes, tops, pageLeft, scale, first, last, host, children } = props;
  const { takesParagraphs, onPick, onAway } = props;
  const root = useRef<HTMLDivElement>(null);
  const sheets = useSheets({ pdf, first, last, pageCount: sizes.length });
  const layout: PageLayout = { tops, sizes, pageLeft, scale };
  const { hover, held, handlers } = usePdfPointer({
    layout,
    root,
    sheets,
    takesParagraphs,
    host,
    onPick,
    onAway,
  });
  return (
    <div ref={root} className={rootClass(hover)} style={props.style} {...handlers}>
      {children}
      {props.asked.map((thread) => (
        <TintLayer key={thread.spot.thread} kind="was" marks={thread.marks} layout={layout} />
      ))}
      <TintLayer kind="now" marks={held ?? props.open} layout={layout} />
      <TintLayer kind="now" marks={props.shown} layout={layout} />
      {hover && !held && (
        <TintLayer
          key={JSON.stringify(hover.pick)}
          kind="over"
          marks={hover.marks}
          layout={layout}
        />
      )}
    </div>
  );
}
