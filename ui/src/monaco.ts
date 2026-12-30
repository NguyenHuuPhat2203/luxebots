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
  getWorker: (_moduleId: string, label: string): Worker => new (WORKERS[label] ?? EditorWorker)(),
};

const SINGLE_FILE_DIAGNOSTICS = { noSemanticValidation: true, noSuggestionDiagnostics: true };
for (const defaults of [
  monaco.typescript.typescriptDefaults,
  monaco.typescript.javascriptDefaults,
]) {
  defaults.setDiagnosticsOptions(SINGLE_FILE_DIAGNOSTICS);
  defaults.setCompilerOptions({
    target: monaco.typescript.ScriptTarget.ESNext,
    jsx: monaco.typescript.JsxEmit.Preserve,
    allowNonTsExtensions: true,
    allowJs: true,
  });
}
const OFFLINE_JSON_DIAGNOSTICS = {
  validate: true,
  allowComments: true,
  trailingCommas: "ignore",
  enableSchemaRequest: false,
} as const;
monaco.json.jsonDefaults.setDiagnosticsOptions(OFFLINE_JSON_DIAGNOSTICS);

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

const PAGE_COLOUR_OF_EDITOR_COLOUR: Readonly<Record<string, string>> = {
  "editor.background": "--surface",
  "editor.foreground": "--fg",
  "editor.lineHighlightBackground": "--surface-2",
  "editorLineNumber.foreground": "--dim",
  "editorLineNumber.activeForeground": "--fg",
  "editorWidget.background": "--surface-2",
  "editorStickyScroll.background": "--surface",
  "editorBracketHighlight.foreground1": "--warning",
  "editorBracketHighlight.foreground2": "--success",
  "editorBracketHighlight.foreground3": "--blue",
  "minimap.background": "--surface",
  "quickInput.background": "--surface-2",
  "quickInputList.focusBackground": "--raised-2",
  "quickInputList.focusForeground": "--fg",
  "menu.background": "--surface-2",
  "menu.foreground": "--fg",
  "menu.selectionBackground": "--raised-2",
  "menu.selectionForeground": "--fg",
  focusBorder: "--accent-ink",
};
const INVISIBLE = "#00000000";

function paintThemes(): void {
  const page = getComputedStyle(document.documentElement);
  const isLight = document.documentElement.dataset.theme === "light";
  const colors = Object.fromEntries(
    Object.entries(PAGE_COLOUR_OF_EDITOR_COLOUR).map(([editorColour, variable]) => [
      editorColour,
      page.getPropertyValue(variable).trim(),
    ]),
  );
  monaco.editor.defineTheme("luxebots", {
    base: isLight ? "vs" : "vs-dark",
    inherit: true,
    rules: [{ token: "keyword.flow", foreground: isLight ? "0000ff" : "569cd6" }],
    colors: {
      ...colors,
      "editor.lineHighlightBorder": INVISIBLE,
      "editorOverviewRuler.border": INVISIBLE,
    },
  });
  monaco.editor.setTheme("luxebots");
}
paintThemes();
new MutationObserver(paintThemes).observe(document.documentElement, {
  attributeFilter: ["data-theme"],
});
void document.fonts.ready.then((): void => monaco.editor.remeasureFonts());

export { monaco };
