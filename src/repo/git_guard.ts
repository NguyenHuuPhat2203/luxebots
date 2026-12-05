/**
 * What a shell command would do with git, read without running it: `gitGuard` gives the refusal an
 * agent reads when its command would write to the repo or the human's history, and null when it
 * is free to run. Pure; the Claude brain asks it before each Bash and PowerShell call.
 */

export type Shell = "bash" | "powershell";

const MENTIONS_GIT = /git/i;

/** Words that start a command in a shell's grammar but are not the command. */
const KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{", "&"]);
const ASSIGNMENT = /^\$?([A-Za-z_][\w:]*)\+?=/;

// ---- reading the command: words, one list per simple command ----

interface Parsed {
  /** the simple commands, each as its words (quotes and escapes taken off) */
  readonly cmds: string[][];
  /** the text of every `$( )` and backtick found inside double quotes */
  readonly subs: string[];
}

/** Index of the `)` that closes the `(` at `open`, or -1. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return i;
  }
  return -1;
}

/** The text of the double-quoted string at `from` and the index of its closing quote, or null. */
function dquote(
  text: string,
  from: number,
  powershell: boolean,
  subs: string[],
): [string, number] | null {
  let value = "";
  for (let i = from + 1; i < text.length; i++) {
    const c = text[i] as string;
    if (c === '"') return [value, i];
    if (c === (powershell ? "`" : "\\")) {
      const next = text[i + 1];
      if (next === undefined) return null;
      if (powershell || '$`"\\\n'.includes(next)) {
        value += next === "\n" ? "" : next;
        i++;
      } else value += c;
    } else if (c === "$" && text[i + 1] === "(") {
      const end = closing(text, i + 1);
      if (end < 0) return null;
      subs.push(text.slice(i + 2, end));
      value += "$"; // a word made by a substitution stays recognisable as dynamic
      i = end;
    } else if (c === "`" && !powershell) {
      const end = text.indexOf("`", i + 1);
      if (end < 0) return null;
      subs.push(text.slice(i + 1, end));
      value += "$";
      i = end;
    } else value += c;
  }
  return null;
}

/**
 * `text` split into simple commands at `; & | ( ) { }` (PowerShell), backticks (bash) and
 * newlines, redirections left out. Null when a quote or a `$(` is left open.
 * ponytail: the body of a here-document is read as commands, so a document with a git command on
 * a line is refused; skip the body up to its delimiter if that ever bites.
 */
function parse(text: string, shell: Shell): Parsed | null {
  const powershell = shell === "powershell";
  const esc = powershell ? "`" : "\\";
  const separators = powershell ? ";&|()\n{}" : ";&|()\n`";
  const cmds: string[][] = [];
  const subs: string[] = [];
  let cmd: string[] = [];
  let word = "";
  let started = false; // a word is open, even an empty one (`''`)
  let target = false; // the next word is a redirection's file
  const endWord = () => {
    if (started) {
      if (!target) cmd.push(word);
      target = false;
    }
    word = "";
    started = false;
  };
  const endCmd = () => {
    endWord();
    if (cmd.length > 0) cmds.push(cmd);
    cmd = [];
    target = false;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (c === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) return null;
      word += text.slice(i + 1, end);
      started = true;
      i = end;
    } else if (c === '"') {
      const quoted = dquote(text, i, powershell, subs);
      if (quoted === null) return null;
      word += quoted[0];
      started = true;
      i = quoted[1];
    } else if (c === esc) {
      const next = text[i + 1];
      if (next === undefined) break;
      if (next !== "\n") {
        word += next;
        started = true;
      }
      i++;
    } else if (c === "#" && !started) {
      const end = text.indexOf("\n", i);
      if (end < 0) break;
      i = end - 1;
    } else if (c === "<" || c === ">") {
      if (text[i + 1] === "(") {
        endWord(); // `<( )`: the paren starts a command
        continue;
      }
      if (/^\d*$/.test(word)) {
        word = ""; // the `2` of `2>`
        started = false;
      } else endWord();
      while (text[i + 1] === c) i++;
      if (text[i + 1] === "&" || (c === ">" && text[i + 1] === "|")) i++;
      target = true;
    } else if (separators.includes(c)) endCmd();
    else if (/\s/.test(c)) endWord();
    else {
      word += c;
      started = true;
    }
  }
  endCmd();
  return { cmds, subs };
}

// ---- git itself ----

const PUBLISHES = new Set(["push", "commit"]);
/** What the spec of the refusals names and git has no read-only form of. */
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

const operands = (args: string[]) => args.filter((a) => !a.startsWith("-"));

/** A listing form: every flag is one of `ok`, and an operand is a pattern only beside a `pattern` flag. */
function lists(args: string[], ok: RegExp, pattern: RegExp): boolean {
  const flags = args.filter((a) => a.startsWith("-"));
  return (
    flags.every((f) => ok.test(f)) &&
    (flags.length === args.length || flags.some((f) => pattern.test(f)))
  );
}

const BRANCH_OK =
  /^(--(list|all|remotes|verbose|show-current|(no-)?contains|(no-)?merged|points-at|sort|format|(no-)?column|(no-)?color|(no-)?abbrev|ignore-case|quiet)(=.*)?|-[arvliq]+)$/;
const BRANCH_PATTERN = /^(--(list|(no-)?contains|(no-)?merged|points-at)(=.*)?|-[a-z]*l[a-z]*)$/;
const TAG_OK =
  /^(--(list|(no-)?contains|(no-)?merged|points-at|sort|format|(no-)?column|(no-)?color|ignore-case|verify)(=.*)?|-[linv\d]+)$/;
const TAG_PATTERN =
  /^(--(list|(no-)?contains|(no-)?merged|points-at|verify)(=.*)?|-[a-z\d]*[lv][a-z\d]*)$/;
const CONFIG_WRITE =
  /^(--(add|unset|unset-all|replace-all|rename-section|remove-section|edit)|-e)$/;
const CONFIG_GET = /^(--get[\w-]*|--list|-l)$/;
const RUNS_PROGRAM = /^(--(upload-pack|receive-pack|exec)(=.*)?|--update-head-ok|-u)$/;

/** The subcommands that read or write by their options: whether these arguments only read. */
const CHECKED = new Map<string, (args: string[]) => boolean>([
  ["branch", (a) => lists(a, BRANCH_OK, BRANCH_PATTERN)],
  ["tag", (a) => lists(a, TAG_OK, TAG_PATTERN)],
  ["stash", (a) => a[0] === "list" || a[0] === "show"],
  ["worktree", (a) => a[0] === "list"],
  [
    "remote",
    (a) =>
      a.every((x) => !x.startsWith("-") || x === "-v" || x === "--verbose") &&
      [undefined, "show", "get-url"].includes(operands(a)[0]),
  ],
  [
    "config",
    (a) => {
      const shows = a.some((x) => x.startsWith("--show-"));
      const first = operands(a);
      return (
        !a.some((x) => CONFIG_WRITE.test(x)) &&
        (a.some((x) => CONFIG_GET.test(x)) ||
          first[0] === "get" ||
          first[0] === "list" ||
          (shows && first.length <= 1))
      );
    },
  ],
  ["submodule", (a) => [undefined, "status", "summary"].includes(operands(a)[0])],
  ["reflog", (a) => a[0] !== "expire" && a[0] !== "delete"],
  [
    "notes",
    (a) =>
      a.every((x) => !x.startsWith("-") || /^--ref(=|$)/.test(x)) &&
      [undefined, "list", "show", "get-ref"].includes(operands(a)[0]),
  ],
  ["apply", (a) => !a.some((x) => /^(--(index|cached|3way)|-3)$/.test(x))],
  ["fetch", (a) => !a.some((x) => RUNS_PROGRAM.test(x))],
  ["ls-remote", (a) => !a.some((x) => RUNS_PROGRAM.test(x))],
  ["grep", (a) => !a.some((x) => /^(--open-files-in-pager.*|-[A-Za-z]*O.*)$/.test(x))],
]);

/** Config keys that make git run a program or load more config. */
const RUNS_CONFIG =
  /^(alias\..+|core\.(hookspath|fsmonitor|sshcommand|pager|editor|askpass|gitproxy)|credential(\..+)?\.helper|diff\.external|diff\..+\.(textconv|command)|pager\..+|filter\..+\.(clean|smudge|process)|gpg(\..+)?\.program|sequence\.editor|merge\..+\.driver|include\.path|includeif\..+\.path|uploadpack\.packobjecthook|protocol\.ext\.allow)$/;
/** Variables of the environment that do the same. */
const RUNS_ENV =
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
  /^(--no-pager|-p|--paginate|-P|--bare|--no-replace-objects|--literal-pathspecs|--glob-pathspecs|--noglob-pathspecs|--icase-pathspecs|--no-optional-locks|--no-lazy-fetch|--exec-path(=.*)?|--html-path|--man-path|--info-path|--list-cmds=.*|--version|-v|--help|-h)$/;

const LEAVES = "luxebots leaves that to the human";
const runsProgram = (what: string) => `${what} can make git run any program: ${LEAVES}`;

function judgeSub(sub: string, args: string[]): string | null {
  if (READS.has(sub) || CHECKED.get(sub)?.(args)) return null;
  if (PUBLISHES.has(sub)) {
    return `git ${sub} is the harness's: luxebots ships and commits the work itself, after the human approves`;
  }
  if (WRITES.has(sub)) {
    return `git ${sub} changes the repo's history or files outside your edits: ${LEAVES}`;
  }
  if (CHECKED.has(sub)) {
    return `git ${sub} in that form changes the repo or runs a program outside your edits: ${LEAVES}`;
  }
  return `git ${sub} is not a git command luxebots lets an agent run: ${LEAVES}`;
}

/** `args` of one `git` call (`env`: the variables set for it); `fed`: more of its args come from a pipe. */
function judgeGit(args: string[], env: string[], fed: boolean): string | null {
  const bad = env.find((e) => RUNS_ENV.test(e));
  if (bad !== undefined) return runsProgram(`git with ${bad} set`);
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith("-")) break;
    const eq = a.indexOf("=");
    const flag = eq < 0 ? a : a.slice(0, eq);
    if (flag === "-c" || flag === "--config-env") {
      const setting = eq < 0 || flag === "-c" ? args[++i] : a.slice(eq + 1);
      const key = (setting ?? "").split("=")[0]?.toLowerCase() ?? "";
      if (RUNS_CONFIG.test(key)) return runsProgram(`git ${flag} ${key}`);
    } else if (GLOBAL_WITH_VALUE.has(flag)) {
      if (eq < 0) i++;
    } else if (!GLOBAL_FLAG.test(a)) {
      return `git ${a} is not a git option luxebots lets an agent use: ${LEAVES}`;
    }
  }
  const sub = args[i];
  if (sub === undefined) return fed ? `git with its subcommand from a pipe: ${LEAVES}` : null;
  return judgeSub(sub, args.slice(i + 1));
}

// ---- what runs another command ----

interface Scope {
  readonly shell: Shell;
  /** the text being read: what a word that cannot be read is judged by */
  readonly text: string;
}
type Runner = (args: string[], at: Scope) => string | null;

/** `args` without the leading options; `withValue` are the ones that take the next word. */
function skipOptions(args: string[], withValue: string[]): string[] {
  let i = 0;
  while (i < args.length && (args[i] as string).startsWith("-")) {
    if (args[i] === "--") {
      i++;
      break;
    }
    i += withValue.includes(args[i] as string) ? 2 : 1;
  }
  return args.slice(i);
}

/** A command that runs the rest of its line (`drop`: words before that command). */
const wrapper =
  (withValue: string[], drop = 0, fed = false): Runner =>
  (args, at) =>
    judge(skipOptions(args, withValue).slice(drop), at, fed);

/** Words a shell runs: one word is a script, several are a command already split. */
const run = (words: string[], at: Scope, shell: Shell) =>
  words.length === 1 ? gitGuard(words[0] as string, shell) : judge(words, at);

/** `bash -c <script>`; a shell that reads its script from a pipe is judged by what the text says. */
const unixShell: Runner = (args, at) => {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (!/^[-+]/.test(a) || a === "--") return null; // a script file
    if (/^-[a-zA-Z]*c/.test(a))
      return args[i + 1] === undefined ? null : gitGuard(args[i + 1] as string, "bash");
    if (/^[-+][oO]$/.test(a)) i++;
  }
  return MENTIONS_GIT.test(at.text) ? `a shell that reads its script from a pipe: ${LEAVES}` : null;
};

const POWERSHELL_COMMAND = /^-c(o(m(m(a(n(d)?)?)?)?)?)?$/i;
const POWERSHELL_VALUE =
  /^-(ex\w*|wd|workingdirectory|if|inputformat|of|outputformat|w|windowstyle|v|version|configurationname|settingsfile)$/i;

/** `pwsh -Command <script>`, `-EncodedCommand <base64>`; `-File` runs a file. */
const powershell: Runner = (args, at) => {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (POWERSHELL_COMMAND.test(a)) return run(args.slice(i + 1), at, "powershell");
    if (/^-(e|ec|encodedcommand)$/i.test(a)) {
      const encoded = args[i + 1];
      return encoded === undefined
        ? null
        : gitGuard(Buffer.from(encoded, "base64").toString("utf16le"), "powershell");
    }
    if (/^-(f|file)$/i.test(a)) return null;
    if (POWERSHELL_VALUE.test(a)) i++;
    else if (!a.startsWith("-")) return null;
  }
  return null;
};

/** `cmd /c <command>`. */
const cmd: Runner = (args, at) => {
  const at2 = args.findIndex((a) => /^\/[ck]$/i.test(a));
  return at2 < 0 ? null : run(args.slice(at2 + 1), at, "powershell");
};

const POWERSHELL_PARAM = /^-(filepath|argumentlist|wait|nonewwindow|passthru|usenewenvironment)$/i;

/** `Start-Process git -ArgumentList status`: the program may follow other parameters. */
const startProcess: Runner = (args, at) => {
  const rest = args.filter((a) => !POWERSHELL_PARAM.test(a));
  for (let i = 0; i < rest.length; i++) {
    const why = judge(rest.slice(i), at);
    if (why !== null) return why;
  }
  return null;
};

/** `find ... -exec <command> ;` */
const find: Runner = (args, at) => {
  for (let i = 0; i < args.length; i++) {
    if (!/^-(exec|execdir|ok|okdir)$/.test(args[i] as string)) continue;
    const end = args.findIndex((a, j) => j > i && (a === ";" || a === "+"));
    const why = judge(args.slice(i + 1, end < 0 ? undefined : end), at);
    if (why !== null) return why;
  }
  return null;
};

const eval_: Runner = (args, at) => gitGuard(args.join(" "), at.shell);

const RUNNERS = new Map<string, Runner>([
  ["env", wrapper(["-u", "-C", "-S", "--unset", "--chdir", "--split-string"])],
  [
    "command",
    (args, at) =>
      args.some((a) => a === "-v" || a === "-V") ? null : judge(skipOptions(args, []), at),
  ],
  ["builtin", wrapper([])],
  ["exec", wrapper(["-a"])],
  ["nohup", wrapper([])],
  ["setsid", wrapper([])],
  ["time", wrapper(["-o", "-f", "--output", "--format"])],
  ["timeout", wrapper(["-s", "-k", "--signal", "--kill-after"], 1)],
  ["nice", wrapper(["-n", "--adjustment"])],
  ["ionice", wrapper(["-c", "-n", "-p", "-P", "-u", "--class", "--classdata"])],
  ["stdbuf", wrapper(["-i", "-o", "-e"])],
  ["watch", wrapper(["-n", "--interval"])],
  ["sudo", wrapper(["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-T", "-U", "-R", "-c"])],
  ["doas", wrapper(["-u", "-C"])],
  [
    "xargs",
    wrapper(
      [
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
      ],
      0,
      true,
    ),
  ],
  ["eval", eval_],
  ["invoke-expression", eval_],
  ["iex", eval_],
  ["pwsh", powershell],
  ["powershell", powershell],
  ["cmd", cmd],
  ["start-process", startProcess],
  ["start", startProcess],
  ["saps", startProcess],
  ["find", find],
  ...["bash", "sh", "zsh", "dash", "ksh", "ash", "fish"].map((s): [string, Runner] => [
    s,
    unixShell,
  ]),
]);

const baseName = (word: string) =>
  (word.split(/[\\/]/).pop() ?? "").toLowerCase().replace(/\.(exe|cmd|bat|com)$/, "");

/** One simple command, as its words: the first of them that is not a variable, a keyword or a wrapper is the program. */
function judge(words: string[], at: Scope, fed = false): string | null {
  const env: string[] = [];
  let i = 0;
  for (; i < words.length; i++) {
    const word = words[i] as string;
    const set = ASSIGNMENT.exec(word);
    if (set !== null) env.push((set[1] as string).replace(/^env:/i, ""));
    else if (at.shell === "powershell" && /^[-+*/%]?=$/.test(words[i + 1] ?? ""))
      return null; // `$x = ...`
    else if (!KEYWORDS.has(word) && !(at.shell === "powershell" && word === ".")) break;
  }
  const head = words[i];
  if (head === undefined) return null;
  if (head.includes("$")) {
    return MENTIONS_GIT.test(at.text)
      ? `a command whose name is not known until it runs: ${LEAVES}`
      : null;
  }
  const name = baseName(head);
  const args = words.slice(i + 1);
  if (name === "git") return judgeGit(args, env, fed);
  const dashed = /^git-([a-z][a-z-]*)$/.exec(name); // git-push as a program of its own
  if (dashed !== null) return judgeGit([dashed[1] as string, ...args], env, fed);
  return RUNNERS.get(name)?.(args, at) ?? null;
}

const UNREADABLE = `luxebots could not read this command well enough to tell whether it runs git: it does not run`;

/**
 * The refusal a model reads when `text` (a command line for `shell`) runs git in a way that writes: a
 * push or a commit, history or files outside the agent's edits, a program git is told to run.
 * Null when it is free to run. Git is found under the wrappers, shells and substitutions that
 * hide it, by its program name, and only a short list of read-only subcommands passes.
 * ponytail: a program the agent writes and runs, or a variable set in one command and used in
 * the next, is out of reach; the sandbox and the prefix rules are the other layers.
 */
export function gitGuard(text: string, shell: Shell): string | null {
  const parsed = parse(text, shell);
  if (parsed === null) return MENTIONS_GIT.test(text) ? UNREADABLE : null;
  for (const sub of parsed.subs) {
    const why = gitGuard(sub, shell);
    if (why !== null) return why;
  }
  for (const words of parsed.cmds) {
    const why = judge(words, { shell, text });
    if (why !== null) return why;
  }
  return null;
}
