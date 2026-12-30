# Wave 2: the page loads in pieces

First chunk `index-*.js`: 748,286 bytes before, 521,271 bytes now (`main` before the refactor: 665,910). `index-*.css` is byte-identical: `App.tsx` imports the stylesheets in the old cascade order.

## Parts

- `components/deferred.tsx`: `React.lazy` plus `preload()`; a view preloaded before its first render shows without a fallback.
- `components/deferred_views.ts`: every lazy view, and `preloadPane`.
- `components/Later.tsx`: the `Suspense` boundary and fallback ("Loading…" in the box of the content), and "This did not load. Reload the page." instead of a blank app when a view or its chunk fails.

## Boundaries

| Lazy | Chunk bytes | Mounted in | Fallback box | Seen in the browser |
| --- | --- | --- | --- | --- |
| AppSettings (preload: gear and plug hover/focus) | 49,428 | `App.tsx` | none (floating window) | yes |
| FigureTab, with FigureView | 3,225 + 44,259 | `middle_tab_body.tsx` | `.canvas` | yes |
| PdfFile | 48,834 | `FileView.tsx` | `.file-tab` | yes |
| GitPane (preload: tab hover/focus; fetches ChangesPane with it) | 23,121 | `pane_bodies.tsx` | `.git` | yes |
| ChangesPane | 11,031 | `pane_bodies.tsx` | bare line | yes, inside Git; not the channel view's own tab |
| BrowserPane | 11,853 | `middle_tab_body.tsx` | `.file-tab` | no: desktop app only |
| DataTable | 9,825 | `FileView.tsx` | `.file-tab` | yes |
| FileTab | 9,410 | `FileView.tsx` | `.file-tab` | yes |
| FilesPane (preload: tab) | 6,087 | `pane_bodies.tsx` | bare line | yes |
| Notebook | 4,426 | `FileView.tsx` | `.file-tab` | yes |
| MarkdownPage | 3,976 | `FileView.tsx` | `.file-tab` | yes |
| CanvasPane (preload: tab) | 3,225 | `pane_bodies.tsx` | `.canvas` | yes |
| GitGraph, with CommitView | 2,903 (shares GitPane's) | `middle_tab_body.tsx` | `.file-tab` | yes |
| PreviewPane | 1,568 | `middle_tab_body.tsx` | `.file-tab` | yes |
| PictureFile | 759 | `FileView.tsx` | `.file-tab` | yes |

Kept in the first chunk: Memory's editor and history (about 3 KB, one click from the bar), TeamPane (open by default).

## Found on the way

- `PdfPage.tsx` returned `drawing.stop` unbound as an effect cleanup: a zoom or close threw and took the app down. Fixed.
- `vite.config.ts`'s `copyPdfjsRuntimeFiles` writes to `dist/assets/pdfjs` whatever `--outDir` says.
