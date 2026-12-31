export type Shell = "bash" | "powershell";

const MENTIONS_GIT = /git/i;

const KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{", "&"]);
const ASSIGNMENT = /^\$?([A-Za-z_][\w:]*)\+?=/;

interface ParsedCommand {
  readonly commands: string[][];
  readonly substitutions: string[];
}

interface Scanned {
  readonly value: string;
  readonly end: number;
}

function closingParenIndex(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return i;
  }
  return -1;
}

function substitutionAt(text: string, position: number, shell: Shell): Scanned | null {
  if (text[position] === "$") {
    const end = closingParenIndex(text, position + 1);
    return end < 0 ? null : { value: text.slice(position + 2, end), end };
  }
  if (shell === "powershell") return null;
  const end = text.indexOf("`", position + 1);
  return end < 0 ? null : { value: text.slice(position + 1, end), end };
}

function startsSubstitution(text: string, position: number, shell: Shell): boolean {
  if (text[position] === "$") return text[position + 1] === "(";
  return text[position] === "`" && shell === "bash";
}

function escapedInQuotes(text: string, position: number, shell: Shell): Scanned | null {
  const next = text[position + 1];
  if (next === undefined) return null;
  if (shell === "bash" && !'$`"\\\n'.includes(next))
    return { value: text[position], end: position };
  return { value: next === "\n" ? "" : next, end: position + 1 };
}

function quotedSubstitution(
  text: string,
  start: number,
  { shell, substitutions }: { shell: Shell; substitutions: string[] },
): Scanned | null {
  const script = substitutionAt(text, start, shell);
  if (script === null) return null;
  substitutions.push(script.value);
  return { value: "$", end: script.end };
}

function readDoubleQuoted(
  text: string,
  from: number,
  { shell, substitutions }: { shell: Shell; substitutions: string[] },
): Scanned | null {
  const escapeMark = shell === "powershell" ? "`" : "\\";
  let value = "";
  for (let i = from + 1; i < text.length; i++) {
    if (text[i] === '"') return { value, end: i };
    let part: Scanned | null = { value: text[i], end: i };
    if (text[i] === escapeMark) part = escapedInQuotes(text, i, shell);
    else if (startsSubstitution(text, i, shell)) {
      part = quotedSubstitution(text, i, { shell, substitutions });
    }
    if (part === null) return null;
    value += part.value;
    i = part.end;
  }
  return null;
}

class CommandLexer {
  private readonly text: string;
  private readonly shell: Shell;
  private readonly escapeMark: string;
  private readonly separators: string;
  private readonly commands: string[][] = [];
  private readonly substitutions: string[] = [];
  private command: string[] = [];
  private word = "";
  private isWordOpen = false;
  private isRedirectTarget = false;

  constructor(text: string, shell: Shell) {
    this.text = text;
    this.shell = shell;
    this.escapeMark = shell === "powershell" ? "`" : "\\";
    this.separators = shell === "powershell" ? ";&|()\n{}" : ";&|()\n`";
  }

  read(): ParsedCommand | null {
    let position = 0;
    while (position < this.text.length) {
      const next = this.step(position);
      if (next === null) return null;
      position = next;
    }
    this.endCommand();
    return { commands: this.commands, substitutions: this.substitutions };
  }

  private step(position: number): number | null {
    const char = this.text[position];
    if (char === "'") return this.singleQuoted(position);
    if (char === '"') return this.doubleQuoted(position);
    if (char === this.escapeMark) return this.escaped(position);
    if (char === "#" && !this.isWordOpen) return this.comment(position);
    if (char === "<" || char === ">") return this.redirect(position);
    if (this.separators.includes(char)) this.endCommand();
    else if (/\s/.test(char)) this.endWord();
    else this.append(char);
    return position + 1;
  }

  private append(part: string): void {
    this.word += part;
    this.isWordOpen = true;
  }

  private singleQuoted(position: number): number | null {
    const end = this.text.indexOf("'", position + 1);
    if (end < 0) return null;
    this.append(this.text.slice(position + 1, end));
    return end + 1;
  }

  private doubleQuoted(position: number): number | null {
    const { shell, substitutions } = this;
    const quoted = readDoubleQuoted(this.text, position, { shell, substitutions });
    if (quoted === null) return null;
    this.append(quoted.value);
    return quoted.end + 1;
  }

  private escaped(position: number): number {
    const next = this.text[position + 1];
    if (next === undefined) return this.text.length;
    if (next !== "\n") this.append(next);
    return position + 2;
  }

  private comment(position: number): number {
    const end = this.text.indexOf("\n", position);
    return end < 0 ? this.text.length : end;
  }

  private redirect(position: number): number {
    const mark = this.text[position];
    if (this.text[position + 1] === "(") {
      this.endWord();
      return position + 1;
    }
    if (/^\d*$/.test(this.word)) {
      this.word = "";
      this.isWordOpen = false;
    } else this.endWord();
    let last = position;
    while (this.text[last + 1] === mark) last++;
    if (this.text[last + 1] === "&" || (mark === ">" && this.text[last + 1] === "|")) last++;
    this.isRedirectTarget = true;
    return last + 1;
  }

  private endWord(): void {
    if (this.isWordOpen) {
      if (!this.isRedirectTarget) this.command.push(this.word);
      this.isRedirectTarget = false;
    }
    this.word = "";
    this.isWordOpen = false;
  }

  private endCommand(): void {
    this.endWord();
    if (this.command.length > 0) this.commands.push(this.command);
    this.command = [];
    this.isRedirectTarget = false;
  }
}

const PUBLISHES = new Set(["push", "commit"]);
const WRITES = new Set([
  "reset",
  "checkout",
  "switch",
  "restore",
  "rebase",
  "merge",
  "clean",
  "update-ref",
  "gc",
  "prune",
  "filter-branch",
  "filter-repo",
  "am",
  "cherry-pick",
  "revert",
  "replace",
  "commit-tree",
  "fast-import",
  "rm",
  "mv",
  "pull",
]);
const READS = new Set([
  "status",
  "diff",
  "log",
  "show",
  "blame",
  "annotate",
  "ls-files",
  "ls-tree",
  "cat-file",
  "rev-parse",
  "rev-list",
  "describe",
  "shortlog",
  "check-ignore",
  "check-attr",
  "merge-base",
  "for-each-ref",
  "show-ref",
  "show-branch",
  "name-rev",
  "diff-tree",
  "diff-index",
  "diff-files",
  "count-objects",
  "cherry",
  "range-diff",
  "whatchanged",
  "var",
  "add",
  "help",
  "version",
]);

function operandsOf(args: string[]): string[] {
  return args.filter((arg) => !arg.startsWith("-"));
}

interface Listing {
  readonly allowed: RegExp;
  readonly pattern: RegExp;
}

function onlyLists(args: string[], { allowed, pattern }: Listing): boolean {
  const flags = args.filter((arg) => arg.startsWith("-"));
  return (
    flags.every((flag) => allowed.test(flag)) &&
    (flags.length === args.length || flags.some((flag) => pattern.test(flag)))
  );
}

const BRANCH_LISTING: Listing = {
  allowed:
    /^(--(list|all|remotes|verbose|show-current|(no-)?contains|(no-)?merged|points-at|sort|format|(no-)?column|(no-)?color|(no-)?abbrev|ignore-case|quiet)(=.*)?|-[arvliq]+)$/,
  pattern: /^(--(list|(no-)?contains|(no-)?merged|points-at)(=.*)?|-[a-z]*l[a-z]*)$/,
};
const TAG_LISTING: Listing = {
  allowed:
    /^(--(list|(no-)?contains|(no-)?merged|points-at|sort|format|(no-)?column|(no-)?color|ignore-case|verify)(=.*)?|-[linv\d]+)$/,
  pattern: /^(--(list|(no-)?contains|(no-)?merged|points-at|verify)(=.*)?|-[a-z\d]*[lv][a-z\d]*)$/,
};
const CONFIG_WRITE =
  /^(--(add|unset|unset-all|replace-all|rename-section|remove-section|edit)|-e)$/;
const CONFIG_GET = /^(--get[\w-]*|--list|-l)$/;
const RUNS_PROGRAM = /^(--(upload-pack|receive-pack|exec)(=.*)?|--update-head-ok|-u)$/;

function isOneOf(word: string | undefined, allowed: readonly (string | undefined)[]): boolean {
  return allowed.includes(word);
}

function onlyReadsRemotes(args: string[]): boolean {
  const hasOnlyVerbose = args.every(
    (arg) => !arg.startsWith("-") || arg === "-v" || arg === "--verbose",
  );
  return hasOnlyVerbose && isOneOf(operandsOf(args)[0], [undefined, "show", "get-url"]);
}

function onlyReadsConfig(args: string[]): boolean {
  if (args.some((arg) => CONFIG_WRITE.test(arg))) return false;
  const shows = args.some((arg) => arg.startsWith("--show-"));
  const operands = operandsOf(args);
  return (
    args.some((arg) => CONFIG_GET.test(arg)) ||
    operands[0] === "get" ||
    operands[0] === "list" ||
    (shows && operands.length <= 1)
  );
}

function onlyReadsNotes(args: string[]): boolean {
  const hasOnlyRef = args.every((arg) => !arg.startsWith("-") || /^--ref(=|$)/.test(arg));
  return hasOnlyRef && isOneOf(operandsOf(args)[0], [undefined, "list", "show", "get-ref"]);
}

function runsNoProgram(args: string[]): boolean {
  return !args.some((arg) => RUNS_PROGRAM.test(arg));
}

function writesNoLocalRef(args: string[]): boolean {
  return operandsOf(args)
    .slice(1)
    .every((refspec) => {
      const target = refspec.slice(refspec.indexOf(":") + 1);
      return !refspec.includes(":") || target === "" || target.startsWith("refs/remotes/");
    });
}

const REFSPEC_FROM_ELSEWHERE = /^--(refm|std)/;

function onlyFetches(args: string[]): boolean {
  const namesItsRefspecs = !args.some((arg) => REFSPEC_FROM_ELSEWHERE.test(arg));
  return namesItsRefspecs && runsNoProgram(args) && writesNoLocalRef(args);
}

type ReadCheck = (args: string[]) => boolean;

const CHECKED_BY_ARGUMENTS: ReadonlyMap<string, ReadCheck> = new Map<string, ReadCheck>([
  ["branch", (args: string[]): boolean => onlyLists(args, BRANCH_LISTING)],
  ["tag", (args: string[]): boolean => onlyLists(args, TAG_LISTING)],
  ["stash", (args: string[]): boolean => args[0] === "list" || args[0] === "show"],
  ["worktree", (args: string[]): boolean => args[0] === "list"],
  ["remote", onlyReadsRemotes],
  ["config", onlyReadsConfig],
  [
    "submodule",
    (args: string[]): boolean => isOneOf(operandsOf(args)[0], [undefined, "status", "summary"]),
  ],
  ["reflog", (args: string[]): boolean => args[0] !== "expire" && args[0] !== "delete"],
  ["notes", onlyReadsNotes],
  [
    "apply",
    (args: string[]): boolean => !args.some((arg) => /^(--(index|cached|3way)|-3)$/.test(arg)),
  ],
  ["fetch", onlyFetches],
  ["ls-remote", runsNoProgram],
  [
    "grep",
    (args: string[]): boolean =>
      !args.some((arg) => /^(--open-files-in-pager.*|-[A-Za-z]*O.*)$/.test(arg)),
  ],
]);

const RUNS_CONFIG =
  /^(alias\..+|core\.(hookspath|fsmonitor|sshcommand|pager|editor|askpass|gitproxy)|credential(\..+)?\.helper|diff\.external|diff\..+\.(textconv|command)|pager\..+|filter\..+\.(clean|smudge|process)|gpg(\..+)?\.(program|defaultkeycommand)|gc\.recentobjectshook|https?\.(.+\.)?(followredirects|curloptresolve)|sequence\.editor|merge\..+\.driver|include\.path|includeif\..+\.path|uploadpack\.packobjecthook|protocol\.ext\.allow)$/;
const RUNS_ENVIRONMENT =
  /^GIT_(SSH|SSH_COMMAND|PAGER|EXTERNAL_DIFF|ASKPASS|EDITOR|SEQUENCE_EDITOR|PROXY_COMMAND|EXEC_PATH|CONFIG\w*)$/i;

const GLOBAL_WITH_VALUE = new Set([
  "-C",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--attr-source",
]);
const GLOBAL_FLAG =
  /^(--no-pager|-p|--paginate|-P|--bare|--no-replace-objects|--literal-pathspecs|--glob-pathspecs|--noglob-pathspecs|--icase-pathspecs|--no-optional-locks|--no-lazy-fetch|--exec-path|--html-path|--man-path|--info-path|--list-cmds=.*|--version|-v|--help|-h)$/;

const NAMES_A_PROGRAM = /^(-c$|--config-env(=|$)|--exec-path=)/;

const LEFT_TO_HUMAN = "luxebots leaves that to the human";

function runsProgramRefusal(what: string): string {
  return `${what} can make git run any program: ${LEFT_TO_HUMAN}`;
}

function refusalForSubcommand(subcommand: string, args: string[]): string | null {
  if (READS.has(subcommand) || CHECKED_BY_ARGUMENTS.get(subcommand)?.(args)) return null;
  if (PUBLISHES.has(subcommand)) {
    return `git ${subcommand} is the harness's: luxebots ships and commits the work itself, after the human approves`;
  }
  if (WRITES.has(subcommand)) {
    return `git ${subcommand} changes the repo's history or files outside your edits: ${LEFT_TO_HUMAN}`;
  }
  if (CHECKED_BY_ARGUMENTS.has(subcommand)) {
    return `git ${subcommand} in that form changes the repo or runs a program outside your edits: ${LEFT_TO_HUMAN}`;
  }
  return `git ${subcommand} is not a git command luxebots lets an agent run: ${LEFT_TO_HUMAN}`;
}

interface GlobalOption {
  readonly refusal: string | null;
  readonly wordsUsed: number;
}

function configOption(args: string[], position: number, flag: string): GlobalOption {
  const arg = args[position];
  const equals = arg.indexOf("=");
  const takesNext = equals < 0 || flag === "-c";
  const setting = takesNext ? args[position + 1] : arg.slice(equals + 1);
  const key = (setting ?? "").split("=")[0]?.toLowerCase() ?? "";
  const refusal = RUNS_CONFIG.test(key) ? runsProgramRefusal(`git ${flag} ${key}`) : null;
  return { refusal, wordsUsed: takesNext ? 2 : 1 };
}

function readGlobalOption(args: string[], position: number): GlobalOption {
  const arg = args[position];
  const equals = arg.indexOf("=");
  const flag = equals < 0 ? arg : arg.slice(0, equals);
  if (flag === "-c" || flag === "--config-env") return configOption(args, position, flag);
  if (GLOBAL_WITH_VALUE.has(flag)) return { refusal: null, wordsUsed: equals < 0 ? 2 : 1 };
  const refusal = GLOBAL_FLAG.test(arg)
    ? null
    : `git ${arg} is not a git option luxebots lets an agent use: ${LEFT_TO_HUMAN}`;
  return { refusal, wordsUsed: 1 };
}

interface GitInvocation {
  readonly args: string[];
  readonly environment: string[];
  readonly isFedByPipe: boolean;
}

function refusalForGit({ args, environment, isFedByPipe }: GitInvocation): string | null {
  const risky = environment.find((name) => RUNS_ENVIRONMENT.test(name));
  if (risky !== undefined) return runsProgramRefusal(`git with ${risky} set`);
  let position = 0;
  while (position < args.length && args[position].startsWith("-")) {
    const { refusal, wordsUsed } = readGlobalOption(args, position);
    if (refusal !== null) return refusal;
    position += wordsUsed;
  }
  const subcommand = args[position];
  if (subcommand !== undefined) {
    return refusalForSubcommand(subcommand, args.slice(position + 1));
  }
  return isFedByPipe ? `git with its subcommand from a pipe: ${LEFT_TO_HUMAN}` : null;
}

interface Scope {
  readonly shell: Shell;
  readonly text: string;
}
type Runner = (args: string[], scope: Scope) => string | null;

function skipOptions(args: string[], withValue: string[]): string[] {
  let position = 0;
  while (position < args.length && args[position].startsWith("-")) {
    if (args[position] === "--") {
      position++;
      break;
    }
    position += withValue.includes(args[position]) ? 2 : 1;
  }
  return args.slice(position);
}

interface WrappedShape {
  readonly droppedWords?: number;
  readonly isFedByPipe?: boolean;
}

function wrapper(
  withValue: string[],
  { droppedWords = 0, isFedByPipe = false }: WrappedShape = {},
): Runner {
  return (args: string[], scope: Scope): string | null =>
    refusalForCommand(skipOptions(args, withValue).slice(droppedWords), scope, isFedByPipe);
}

const SPLIT_STRING = /^(?:-[i0v]*S|--s[a-z-]*(?:=|$))(.*)$/s;

function splitStringAt(args: string[]): number {
  let position = 0;
  while (position < args.length && args[position].startsWith("-") && args[position] !== "--") {
    if (SPLIT_STRING.test(args[position])) return position;
    position += ENV_WITH_VALUE.includes(args[position]) ? 2 : 1;
  }
  return -1;
}

function envRunner(args: string[], scope: Scope): string | null {
  const split = splitStringAt(args);
  if (split < 0) return refusalForCommand(skipOptions(args, ENV_WITH_VALUE), scope);
  const attached = SPLIT_STRING.exec(args[split])?.[1] ?? "";
  const value = attached === "" ? (args[split + 1] ?? "") : attached;
  const rest = args.slice(split + (attached === "" ? 2 : 1));
  return gitGuard([value, ...rest].join(" "), "bash");
}

const PRINTS_OR_SEARCHES: ReadonlySet<string> = new Set([
  "echo",
  "printf",
  "grep",
  "rg",
  "ag",
  "man",
  "findstr",
  "select-string",
  "write-output",
  "write-host",
]);

function refusalForNamedGit(words: string[], scope: Scope): string | null {
  const args = words.slice(1);
  let position = 0;
  while (position < args.length && args[position].startsWith("-")) {
    const arg = args[position];
    const { refusal, wordsUsed } = readGlobalOption(args, position);
    if (refusal !== null) return NAMES_A_PROGRAM.test(arg) ? refusal : null;
    position += wordsUsed;
  }
  const subcommand = args[position] ?? "";
  return PUBLISHES.has(subcommand) || WRITES.has(subcommand)
    ? refusalForCommand(words, scope)
    : null;
}

function refusalForUnknownWrapper(name: string, args: string[], scope: Scope): string | null {
  if (PRINTS_OR_SEARCHES.has(name)) return null;
  for (const [position, arg] of args.entries()) {
    if (programName(arg) !== "git") continue;
    const refusal = refusalForNamedGit(args.slice(position), scope);
    if (refusal !== null) return refusal;
  }
  return null;
}

function refusalForWords(words: string[], scope: Scope, shell: Shell): string | null {
  return words.length === 1 ? gitGuard(words[0], shell) : refusalForCommand(words, scope);
}

function unixShell(args: string[], scope: Scope): string | null {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!/^[-+]/.test(arg) || arg === "--") return null;
    if (/^-[a-zA-Z]*c/.test(arg))
      return args[i + 1] === undefined ? null : gitGuard(args[i + 1], "bash");
    if (/^[-+][oO]$/.test(arg)) i++;
  }
  return MENTIONS_GIT.test(scope.text)
    ? `a shell that reads its script from a pipe: ${LEFT_TO_HUMAN}`
    : null;
}

const POWERSHELL_COMMAND = /^-c(o(m(m(a(n(d)?)?)?)?)?)?$/i;
const POWERSHELL_VALUE =
  /^-(ex\w*|wd|workingdirectory|if|inputformat|of|outputformat|w|windowstyle|v|version|configurationname|settingsfile)$/i;

function encodedRefusal(encoded: string | undefined): string | null {
  if (encoded === undefined) return null;
  return gitGuard(Buffer.from(encoded, "base64").toString("utf16le"), "powershell");
}

function powershell(args: string[], scope: Scope): string | null {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (POWERSHELL_COMMAND.test(arg))
      return refusalForWords(args.slice(i + 1), scope, "powershell");
    if (/^-(e|ec|encodedcommand)$/i.test(arg)) return encodedRefusal(args[i + 1]);
    if (/^-(f|file)$/i.test(arg)) return null;
    if (POWERSHELL_VALUE.test(arg)) i++;
    else if (!arg.startsWith("-")) return null;
  }
  return null;
}

function cmdExe(args: string[], scope: Scope): string | null {
  const commandIndex = args.findIndex((arg) => /^\/[ck]$/i.test(arg));
  return commandIndex < 0
    ? null
    : refusalForWords(args.slice(commandIndex + 1), scope, "powershell");
}

const POWERSHELL_PARAM = /^-(filepath|argumentlist|wait|nonewwindow|passthru|usenewenvironment)$/i;

function startProcess(args: string[], scope: Scope): string | null {
  const rest = args.filter((arg) => !POWERSHELL_PARAM.test(arg));
  for (let i = 0; i < rest.length; i++) {
    const refusal = refusalForCommand(rest.slice(i), scope);
    if (refusal !== null) return refusal;
  }
  return null;
}

function find(args: string[], scope: Scope): string | null {
  for (let i = 0; i < args.length; i++) {
    if (!/^-(exec|execdir|ok|okdir)$/.test(args[i])) continue;
    const end = args.findIndex((arg, j) => j > i && (arg === ";" || arg === "+"));
    const refusal = refusalForCommand(args.slice(i + 1, end < 0 ? undefined : end), scope);
    if (refusal !== null) return refusal;
  }
  return null;
}

function evalRunner(args: string[], scope: Scope): string | null {
  return gitGuard(args.join(" "), scope.shell);
}

function lookup(args: string[], scope: Scope): string | null {
  if (args.some((arg) => arg === "-v" || arg === "-V")) return null;
  return refusalForCommand(skipOptions(args, []), scope);
}

const XARGS_WITH_VALUE: string[] = [
  "-n",
  "-I",
  "-L",
  "-P",
  "-d",
  "-s",
  "-E",
  "-a",
  "--max-args",
  "--max-procs",
  "--delimiter",
  "--arg-file",
  "--max-lines",
  "--replace",
  "--eof",
];

const ENV_WITH_VALUE: string[] = ["-u", "-C", "--unset", "--chdir"];

const UNIX_SHELLS: readonly string[] = ["bash", "sh", "zsh", "dash", "ksh", "ash", "fish"];

const RUNNERS: ReadonlyMap<string, Runner> = new Map<string, Runner>([
  ["env", envRunner],
  ["command", lookup],
  ["builtin", wrapper([])],
  ["exec", wrapper(["-a"])],
  ["nohup", wrapper([])],
  ["setsid", wrapper([])],
  ["time", wrapper(["-o", "-f", "--output", "--format"])],
  ["timeout", wrapper(["-s", "-k", "--signal", "--kill-after"], { droppedWords: 1 })],
  ["nice", wrapper(["-n", "--adjustment"])],
  ["ionice", wrapper(["-c", "-n", "-p", "-P", "-u", "--class", "--classdata"])],
  ["stdbuf", wrapper(["-i", "-o", "-e"])],
  ["watch", wrapper(["-n", "--interval"])],
  ["sudo", wrapper(["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-T", "-U", "-R", "-c"])],
  ["doas", wrapper(["-u", "-C"])],
  ["xargs", wrapper(XARGS_WITH_VALUE, { isFedByPipe: true })],
  ["eval", evalRunner],
  ["invoke-expression", evalRunner],
  ["iex", evalRunner],
  ["pwsh", powershell],
  ["powershell", powershell],
  ["cmd", cmdExe],
  ["start-process", startProcess],
  ["start", startProcess],
  ["saps", startProcess],
  ["find", find],
  ...UNIX_SHELLS.map((name): [string, Runner] => [name, unixShell]),
]);

function programName(word: string): string {
  return (word.split(/[\\/]/).pop() ?? "").toLowerCase().replace(/\.(exe|cmd|bat|com)$/, "");
}

interface ProgramStart {
  readonly programAt: number;
  readonly environment: string[];
}

function programStart(words: string[], shell: Shell): ProgramStart | null {
  const environment: string[] = [];
  let position = 0;
  for (; position < words.length; position++) {
    const word = words[position];
    const assigned = ASSIGNMENT.exec(word);
    if (assigned !== null) {
      environment.push(assigned[1].replace(/^env:/i, ""));
    } else if (shell === "powershell" && /^[-+*/%]?=$/.test(words[position + 1] ?? "")) {
      return null;
    } else if (!KEYWORDS.has(word) && !(shell === "powershell" && word === ".")) break;
  }
  return { programAt: position, environment };
}

function refusalForCommand(words: string[], scope: Scope, isFedByPipe = false): string | null {
  const start = programStart(words, scope.shell);
  if (start === null) return null;
  const { programAt, environment } = start;
  const head = words[programAt];
  if (head === undefined) return null;
  if (head.includes("$")) {
    return MENTIONS_GIT.test(scope.text)
      ? `a command whose name is not known until it runs: ${LEFT_TO_HUMAN}`
      : null;
  }
  const name = programName(head);
  const args = words.slice(programAt + 1);
  if (name === "git") return refusalForGit({ args, environment, isFedByPipe });
  const dashed = /^git-([a-z][a-z-]*)$/.exec(name);
  if (dashed !== null) {
    return refusalForGit({ args: [dashed[1], ...args], environment, isFedByPipe });
  }
  const runner = RUNNERS.get(name);
  return runner ? runner(args, scope) : refusalForUnknownWrapper(name, args, scope);
}

const UNREADABLE_REFUSAL =
  "luxebots could not read this command well enough to tell whether it runs git: it does not run";

export function gitGuard(text: string, shell: Shell): string | null {
  const parsed = new CommandLexer(text, shell).read();
  if (parsed === null) return MENTIONS_GIT.test(text) ? UNREADABLE_REFUSAL : null;
  for (const substitution of parsed.substitutions) {
    const refusal = gitGuard(substitution, shell);
    if (refusal !== null) return refusal;
  }
  for (const words of parsed.commands) {
    const refusal = refusalForCommand(words, { shell, text });
    if (refusal !== null) return refusal;
  }
  return null;
}
