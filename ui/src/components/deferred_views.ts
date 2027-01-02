import type { PaneId } from "../pane_layout.ts";
import { type Deferred, deferred } from "./deferred.tsx";

export const AppSettings: Deferred<Parameters<typeof import("./AppSettings.tsx").default>[0]> =
  deferred(async () => (await import("./AppSettings.tsx")).default);

export const BrowserPane: Deferred<Parameters<typeof import("./BrowserPane.tsx").default>[0]> =
  deferred(async () => (await import("./BrowserPane.tsx")).default);

export const PreviewPane: Deferred<Parameters<typeof import("./PreviewPane.tsx").default>[0]> =
  deferred(async () => (await import("./PreviewPane.tsx")).default);

export const GitGraph: Deferred<Parameters<typeof import("./GitGraph.tsx").default>[0]> = deferred(
  async () => (await import("./GitGraph.tsx")).default,
);

export const CanvasPane: Deferred<Parameters<typeof import("./CanvasPane.tsx").default>[0]> =
  deferred(async () => (await import("./CanvasPane.tsx")).default);

export const FigureTab: Deferred<Parameters<typeof import("./CanvasPane.tsx").FigureTab>[0]> =
  deferred(async () => (await import("./CanvasPane.tsx")).FigureTab);

export const FilesPane: Deferred<Parameters<typeof import("./FilesPane.tsx").default>[0]> =
  deferred(async () => (await import("./FilesPane.tsx")).default);

export const ChangesPane: Deferred<Parameters<typeof import("./ChangesPane.tsx").default>[0]> =
  deferred(async () => (await import("./ChangesPane.tsx")).default);

export const GitPane: Deferred<Parameters<typeof import("./GitPane.tsx").default>[0]> = deferred(
  async () => {
    const [pane] = await Promise.all([import("./GitPane.tsx"), ChangesPane.preload()]);
    return pane.default;
  },
);

export const FileTab: Deferred<Parameters<typeof import("./FileTab.tsx").default>[0]> = deferred(
  async () => (await import("./FileTab.tsx")).default,
);

export const DataTable: Deferred<Parameters<typeof import("./DataTable.tsx").default>[0]> =
  deferred(async () => (await import("./DataTable.tsx")).default);

export const MarkdownPage: Deferred<Parameters<typeof import("./MarkdownPage.tsx").default>[0]> =
  deferred(async () => (await import("./MarkdownPage.tsx")).default);

export const Notebook: Deferred<Parameters<typeof import("./Notebook.tsx").default>[0]> = deferred(
  async () => (await import("./Notebook.tsx")).default,
);

export const PdfFile: Deferred<Parameters<typeof import("./PdfFile.tsx").default>[0]> = deferred(
  async () => (await import("./PdfFile.tsx")).default,
);

export const PictureFile: Deferred<Parameters<typeof import("./PictureFile.tsx").default>[0]> =
  deferred(async () => (await import("./PictureFile.tsx")).default);

export const PlanEditor: Deferred<Parameters<typeof import("./PlanEditor.tsx").default>[0]> =
  deferred(async () => (await import("./PlanEditor.tsx")).default);

export const PlanRun: Deferred<Parameters<typeof import("./PlanRun.tsx").default>[0]> = deferred(
  async () => (await import("./PlanRun.tsx")).default,
);

const PANE_VIEWS: Partial<Record<PaneId, { preload: () => Promise<void> }>> = {
  files: FilesPane,
  canvas: CanvasPane,
  git: GitPane,
};

export function preloadPane(pane: PaneId): void {
  void PANE_VIEWS[pane]?.preload();
}
