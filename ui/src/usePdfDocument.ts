import { useEffect, useState } from "react";
import type { PageSize } from "./pdf_spots.ts";
import { type LoadedPdf, openPdf } from "./pdf_reader.ts";
import { type FileTagOptions, useFileTag } from "./useFileTag.ts";
import { fileAt } from "./useFileText.ts";

export type OpenedPdf = { readonly pdf: LoadedPdf; readonly sizes: PageSize[] };
export type PdfLock = {
  readonly answer: (password: string) => void;
  readonly wrong: boolean;
};
export type PdfDocument = {
  readonly opened: OpenedPdf | null;
  readonly locked: PdfLock | null;
  readonly why: string;
};

async function sizesOf(pdf: LoadedPdf): Promise<PageSize[]> {
  const numbers = Array.from({ length: pdf.numPages }, (_, i) => i + 1);
  return Promise.all(
    numbers.map(async (pageNumber) => {
      const viewport = (await pdf.getPage(pageNumber)).getViewport({ scale: 1 });
      return { width: viewport.width, height: viewport.height };
    }),
  );
}

export function usePdfDocument({ chat, file, subscribe }: FileTagOptions): PdfDocument {
  const { tag, why: tagWhy } = useFileTag({ chat, file, subscribe });
  const [opened, setOpened] = useState<OpenedPdf | null>(null);
  const [openFailure, setOpenFailure] = useState("");
  const [locked, setLocked] = useState<PdfLock | null>(null);
  useEffect(() => {
    if (tag === null) return;
    let isLeft = false;
    let stopLoading: () => void = (): void => undefined;
    setOpenFailure("");
    const open = async (): Promise<void> => {
      const url = `${fileAt("picture", chat, file)}&v=${encodeURIComponent(tag)}`;
      const loading = await openPdf(url, (answer, wrong) => setLocked({ answer, wrong }));
      stopLoading = loading.stop;
      if (isLeft) return stopLoading();
      const pdf = await loading.doc;
      const sizes = await sizesOf(pdf);
      if (isLeft) return;
      setLocked(null);
      setOpened({ pdf, sizes });
    };
    open().catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : error;
      if (!isLeft) setOpenFailure(`This PDF could not be opened: ${reason}`);
    });
    return (): void => {
      isLeft = true;
      stopLoading();
    };
  }, [tag, chat, file]);
  return { opened, locked, why: tagWhy || openFailure };
}
