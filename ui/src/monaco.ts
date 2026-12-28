/// <reference types="vite/client" />
// The editor of the file tabs: Monaco, VS Code's own. This module is large, so `buffers.ts` loads it with the first file.
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import CssWorker from "monaco-editor/language/css/css.worker.js?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker.js?worker";
import JsonWorker from "monaco-editor/language/json/json.worker.js?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker.js?worker";

const WORKERS: Record<string, new () => Worker> = {
  css: CssWorker,
  scss: CssWorker,
  less: CssWorker,
  html: HtmlWorker,
  handlebars: HtmlWorker,
  razor: HtmlWorker,
  json: JsonWorker,
  typescript: TsWorker,
  javascript: TsWorker,
};
globalThis.MonacoEnvironment = {
  getWorker: (_id, label) => new (WORKERS[label] ?? EditorWorker)(),
};

// it knows one file, not the project: an import it cannot follow is no mistake of the human's
for (const of of [monaco.typescript.typescriptDefaults, monaco.typescript.javascriptDefaults]) {
  of.setDiagnosticsOptions({ noSemanticValidation: true, noSuggestionDiagnostics: true });
  of.setCompilerOptions({
    target: monaco.typescript.ScriptTarget.ESNext,
    jsx: monaco.typescript.JsxEmit.Preserve,
    allowNonTsExtensions: true,
    allowJs: true,
  });
}
monaco.json.jsonDefaults.setDiagnosticsOptions({
  validate: true,
  allowComments: true,
  trailingCommas: "ignore",
  enableSchemaRequest: false, // nothing here reaches the network
});

monaco.languages.register({ id: "ini", extensions: [".toml"] });
monaco.languages.register({ id: "html", extensions: [".vue", ".svelte"] });
monaco.languages.register({ id: "latex", extensions: [".tex", ".sty", ".cls"] });
monaco.languages.setLanguageConfiguration("latex", {
  comments: { lineComment: "%" },
  brackets: [
    ["{", "}"],
    ["[", "]"],
    ["(", ")"],
  ],
  autoClosingPairs: [
    { open: "{", close: "}" },
    { open: "[", close: "]" },
    { open: "(", close: ")" },
    { open: "$", close: "$" },
  ],
});
monaco.languages.setMonarchTokensProvider("latex", {
  tokenizer: {
    root: [
      [/%.*$/, "comment"],
      [/\\(?:begin|end|(?:sub)*section|chapter|part|documentclass|usepackage)\b\*?/, "keyword"],
      [/\\(?:[a-zA-Z@]+\*?|.)/, "type"],
      [/\$\$?/, "string"],
      [/[{}[\]()]/, "@brackets"],
      [/-?\d*\.?\d+\s*(?:pt|em|ex|in|cm|mm)?\b/, "number"],
    ],
  },
});

/** Its two themes in the page's colours. No violet: VS Code's own have it for `if` and `return`, and for a pair of brackets. */
function paint() {
  const page = getComputedStyle(document.documentElement);
  const of = (name: string) => page.getPropertyValue(name).trim();
  const light = document.documentElement.dataset.theme === "light";
  monaco.editor.defineTheme("luxebots", {
    base: light ? "vs" : "vs-dark",
    inherit: true,
    rules: [{ token: "keyword.flow", foreground: light ? "0000ff" : "569cd6" }],
    colors: {
      "editor.background": of("--surface"),
      "editor.foreground": of("--fg"),
      "editor.lineHighlightBackground": of("--surface-2"),
      "editor.lineHighlightBorder": "#00000000",
      "editorLineNumber.foreground": of("--dim"),
      "editorLineNumber.activeForeground": of("--fg"),
      "editorWidget.background": of("--surface-2"),
      "editorStickyScroll.background": of("--surface"),
      "editorOverviewRuler.border": "#00000000",
      "editorBracketHighlight.foreground1": of("--warning"),
      "editorBracketHighlight.foreground2": of("--success"),
      "editorBracketHighlight.foreground3": of("--blue"),
      "minimap.background": of("--surface"),
      "quickInput.background": of("--surface-2"),
      "quickInputList.focusBackground": of("--raised-2"),
      "quickInputList.focusForeground": of("--fg"),
      "menu.background": of("--surface-2"),
      "menu.foreground": of("--fg"),
      "menu.selectionBackground": of("--raised-2"),
      "menu.selectionForeground": of("--fg"),
      focusBorder: of("--accent-ink"),
    },
  });
  monaco.editor.setTheme("luxebots");
}
paint();
new MutationObserver(paint).observe(document.documentElement, {
  attributeFilter: ["data-theme"],
});
void document.fonts.ready.then(() => monaco.editor.remeasureFonts());

export { monaco };
