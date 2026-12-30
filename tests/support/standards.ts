import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { Lang, parse, type SgNode } from "@ast-grep/napi";

export type StandardRule = "comment" | "short-name";

export interface Violation {
  readonly file: string;
  readonly line: number;
  readonly rule: StandardRule;
  readonly text: string;
}

const ROOT: string = path.resolve(import.meta.dirname, "..", "..");
const CHECKED_PATHS: readonly string[] = [
  "src",
  "ui/src",
  "ui/index.html",
  "ui/vite.config.ts",
  "tests",
  "desktop",
  ".github",
  ".gitattributes",
  ".gitignore",
];
const SKIPPED_FOLDERS: ReadonlySet<string> = new Set([
  "node_modules",
  "dist",
  "release",
  "fixtures",
  "personas",
  ".cache",
  ".luxebots",
]);
const PARSED_LANGUAGES: ReadonlyMap<string, Lang> = new Map([
  [".ts", Lang.TypeScript],
  [".tsx", Lang.Tsx],
  [".cjs", Lang.JavaScript],
  [".mjs", Lang.JavaScript],
  [".js", Lang.JavaScript],
  [".css", Lang.Css],
  [".html", Lang.Html],
]);
const LINE_COMMENT_MARKS: ReadonlyMap<string, readonly string[]> = new Map([
  [".yml", ["#"]],
  [".yaml", ["#"]],
  [".nsi", [";", "#"]],
  [".nsh", [";", "#"]],
  [".gitattributes", ["#"]],
  [".gitignore", ["#"]],
  [".npmrc", ["#", ";"]],
]);
const SHORT_NAME_LENGTH: number = 2;
const ALLOWED_SHORT_NAMES: ReadonlySet<string> = new Set([
  "i",
  "j",
  "x",
  "y",
  "z",
  "id",
  "ok",
  "fs",
  "os",
  "_",
]);
const KEPT_FIELD_NAMES: ReadonlyMap<string, string> = new Map([
  [
    "at",
    "a time kept in logged messages, canvas.json, copies.json, the originals' index, bot.json, the notes journal, retirement requests and feature events",
  ],
  [
    "by",
    "who did it, kept in retirement requests and the notes journal and sent in replies read from stores",
  ],
  [
    "on",
    "a switch kept in git.json, mcp.json, settings.json, inbox.json, trust.json, bot.json, the bot's state and feature events; also Plotly's on()",
  ],
  [
    "to",
    "the answer to a copy's slip and the new name of a renamed file, both sent by the page; a mail header",
  ],
  ["cc", "a mail header, printed by its name into the kept mail"],
  ["pr", "a copy's request to merge, kept in copies.json"],
  ["of", "the chats of the features, kept in their links file"],
  ["do", "the action in a request body the page sends"],
  ["go", "whether to switch to a new branch, in a request body the page sends"],
  ["n", "a note version's number, kept in the notes journal"],
  ["c", "a figure mark's colour, kept in canvas.json and localStorage"],
  ["k", "a figure mark's kind, kept in canvas.json and localStorage"],
  ["p", "a pen mark's points, kept in canvas.json and localStorage"],
  ["t", "a text mark's words kept in canvas.json, Discord's event name and Plotly's top margin"],
  ["s", "Discord's sequence number"],
  ["d", "Discord's event data"],
  ["op", "Discord's opcode"],
  ["ts", "Slack's message timestamp"],
  ["w", "the floating window's width kept in localStorage and Plotly's plot width"],
  ["h", "the floating window's height kept in localStorage and Plotly's plot height"],
  ["l", "Plotly's left margin"],
]);
const FIELD_PARENTS: ReadonlySet<string> = new Set([
  "property_signature",
  "method_signature",
  "enum_assignment",
  "enum_body",
]);
const BINDING_PARENTS: ReadonlyMap<string, string | null> = new Map([
  ["variable_declarator", "name"],
  ["required_parameter", "pattern"],
  ["optional_parameter", "pattern"],
  ["catch_clause", "parameter"],
  ["arrow_function", "parameter"],
  ["function_declaration", "name"],
  ["generator_function_declaration", "name"],
  ["function_expression", "name"],
  ["for_in_statement", "left"],
  ["pair_pattern", "value"],
  ["assignment_pattern", "left"],
  ["object_assignment_pattern", "left"],
  ["array_pattern", null],
  ["rest_pattern", null],
]);
const TYPE_DECLARATIONS: ReadonlySet<string> = new Set([
  "class_declaration",
  "abstract_class_declaration",
  "interface_declaration",
  "type_alias_declaration",
  "enum_declaration",
]);
const MEMBER_DECLARATIONS: ReadonlySet<string> = new Set([
  "method_definition",
  "public_field_definition",
]);
const PARAMETER_KINDS: ReadonlySet<string> = new Set(["required_parameter", "optional_parameter"]);

function isNamedBy(parent: SgNode, fieldName: string | null, node: SgNode): boolean {
  if (fieldName === null) return true;
  return parent.field(fieldName)?.id() === node.id();
}

function declaresAName(node: SgNode): boolean {
  const parent: SgNode | null = node.parent();
  if (parent === null) return false;
  const kind: string = String(node.kind());
  const parentKind: string = String(parent.kind());
  if (kind === "shorthand_property_identifier_pattern") return true;
  if (kind === "identifier" && BINDING_PARENTS.has(parentKind)) {
    return isNamedBy(parent, BINDING_PARENTS.get(parentKind) ?? null, node);
  }
  if (kind === "type_identifier") {
    return TYPE_DECLARATIONS.has(parentKind) && isNamedBy(parent, "name", node);
  }
  if (kind === "property_identifier") {
    if (FIELD_PARENTS.has(parentKind)) {
      return (
        !KEPT_FIELD_NAMES.has(node.text()) &&
        (parentKind === "enum_body" || isNamedBy(parent, "name", node))
      );
    }
    return MEMBER_DECLARATIONS.has(parentKind) && isNamedBy(parent, "name", node);
  }
  return false;
}

function enclosingParameter(node: SgNode): SgNode | null {
  const lone: SgNode | null = node.parent();
  if (lone !== null && lone.field("parameter")?.id() === node.id()) return node;
  const found: SgNode | undefined = node
    .ancestors()
    .find((ancestor: SgNode): boolean => PARAMETER_KINDS.has(String(ancestor.kind())));
  return found ?? null;
}

function functionOfParameter(parameter: SgNode): SgNode | null {
  const parent: SgNode | null = parameter.parent();
  if (parent === null) return null;
  return String(parent.kind()) === "formal_parameters" ? parent.parent() : parent;
}

function isParameterOfOneExpressionArrow(node: SgNode): boolean {
  const parameter: SgNode | null = enclosingParameter(node);
  const owner: SgNode | null = parameter === null ? null : functionOfParameter(parameter);
  if (owner === null || String(owner.kind()) !== "arrow_function") return false;
  return String(owner.field("body")?.kind()) !== "statement_block";
}

function shortNames(root: SgNode, file: string): Violation[] {
  const candidates: SgNode[] = root.findAll({
    rule: {
      any: [
        { kind: "identifier" },
        { kind: "shorthand_property_identifier_pattern" },
        { kind: "type_identifier" },
        { kind: "property_identifier" },
      ],
      regex: `^[A-Za-z_$]{1,${SHORT_NAME_LENGTH}}$`,
    },
  });
  return candidates
    .filter((node: SgNode): boolean => !ALLOWED_SHORT_NAMES.has(node.text()))
    .filter(declaresAName)
    .filter((node: SgNode): boolean => !isParameterOfOneExpressionArrow(node))
    .map(
      (node: SgNode): Violation => ({
        file,
        line: node.range().start.line + 1,
        rule: "short-name",
        text: node.text(),
      }),
    );
}

function parsedComments(root: SgNode, file: string): Violation[] {
  return root.findAll({ rule: { kind: "comment" } }).map(
    (node: SgNode): Violation => ({
      file,
      line: node.range().start.line + 1,
      rule: "comment",
      text: node.text().split("\n")[0]?.slice(0, 80) ?? "",
    }),
  );
}

function lineComments(text: string, marks: readonly string[], file: string): Violation[] {
  const violations: Violation[] = [];
  text.split("\n").forEach((line: string, index: number): void => {
    const trimmed: string = line.trim();
    if (marks.some((mark: string): boolean => trimmed.startsWith(mark))) {
      violations.push({ file, line: index + 1, rule: "comment", text: trimmed.slice(0, 80) });
    }
  });
  return violations;
}

function isTypeScript(language: Lang): boolean {
  return language === Lang.TypeScript || language === Lang.Tsx;
}

export function violationsOf(file: string): Violation[] {
  const absolute: string = path.resolve(ROOT, file);
  const shown: string = path.relative(ROOT, absolute).replaceAll("\\", "/");
  const extension: string = path.extname(absolute) || path.basename(absolute);
  const text: string = readFileSync(absolute, "utf-8");
  const marks: readonly string[] | undefined = LINE_COMMENT_MARKS.get(extension);
  if (marks !== undefined) return lineComments(text, marks, shown);
  const language: Lang | undefined = PARSED_LANGUAGES.get(extension);
  if (language === undefined) return [];
  const root: SgNode = parse(language, text).root();
  const names: Violation[] = isTypeScript(language) ? shortNames(root, shown) : [];
  return [...parsedComments(root, shown), ...names];
}

function filesUnder(target: string): string[] {
  const absolute: string = path.resolve(ROOT, target);
  if (!existsSync(absolute)) return [];
  if (statSync(absolute).isFile()) return [absolute];
  return readdirSync(absolute, { withFileTypes: true }).flatMap((entry): string[] => {
    if (SKIPPED_FOLDERS.has(entry.name) || entry.isSymbolicLink()) return [];
    if (entry.isDirectory()) return filesUnder(path.join(absolute, entry.name));
    return [path.join(absolute, entry.name)];
  });
}

export function violationsIn(targets: readonly string[] = CHECKED_PATHS): Violation[] {
  return targets.flatMap(filesUnder).flatMap(violationsOf);
}

function listedFiles(argument: string): string[] {
  if (!argument.startsWith("@")) return [argument];
  return readFileSync(argument.slice(1), "utf-8")
    .split("\n")
    .map((line: string): string => line.trim())
    .filter((line: string): boolean => line !== "");
}

function main(targets: readonly string[]): void {
  const found: Violation[] = violationsIn(targets.length > 0 ? targets : CHECKED_PATHS);
  for (const violation of found) {
    console.log(`${violation.file}:${violation.line} ${violation.rule} ${violation.text}`);
  }
  const comments: number = found.filter((violation) => violation.rule === "comment").length;
  console.log(`${comments} comments, ${found.length - comments} short names`);
  console.log(`${KEPT_FIELD_NAMES.size} short field names kept, each with its reason`);
  process.exitCode = found.length > 0 ? 1 : 0;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === import.meta.filename) {
  main(process.argv.slice(2).flatMap(listedFiles));
}
