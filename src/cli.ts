import { createServer, type Server } from "node:http";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { CORE_STOP_MS, DEFAULT_PORT } from "./core/defaults.ts";
import { AUTO, asEffort, EFFORTS } from "./core/domain.ts";
import { holdsOlderFieldNames, migrateFieldNames } from "./core/field_names_migration.ts";
import { homeDir, sealHome } from "./core/home.ts";
import { VERSION } from "./core/release.ts";
import { type KeyState, openSecretKey, PLAIN_STORE, Secrets } from "./core/secrets.ts";
import { type Migrated, migrateSecrets, scrubPlainCopies } from "./core/secrets_migration.ts";
import { Settings, validRemoteOrigin } from "./core/settings.ts";
import { Users } from "./core/users.ts";
import type { SecretRow } from "./core/wire.ts";
import type * as Composition from "./server/compose.ts";
import type { Composed, ComposeOptions, Parts } from "./server/compose.ts";
import { EDITOR_TOOLS, type EditorTools } from "./server/editor/tools.ts";
import { holdsKey, LocalAccess } from "./server/local_access.ts";
import type { App } from "./server/server.ts";
import {
  ClaimError,
  claimHome,
  dropRecord,
  holder,
  liveRecord,
  recordOfOlderVersion,
  type ServerRecord,
} from "./server/server_record.ts";
import type { ApiError } from "./server/tui/client.ts";
import type { Terminal, TerminalInput } from "./server/tui/screen.ts";
import { withTimeout } from "./std/aio.ts";
import { errorText, InvalidValueError } from "./std/errors.ts";
import { resolveReal } from "./std/files.ts";
import { openBrowser } from "./std/proc.ts";
import { accountKeyKeeper } from "./std/seal.ts";

export type { Personal } from "./server/compose.ts";

let loadedComposition: typeof Composition | null = null;

async function loadComposition(): Promise<void> {
  loadedComposition ??= await import("./server/compose.ts");
}

function composition(): typeof Composition {
  if (loadedComposition === null) throw new Error("the composition root is not loaded yet");
  return loadedComposition;
}

const DEFAULT_HOST: string = "127.0.0.1";

const USAGE: string =
  "usage: luxebots [-h] [--version] [--port PORT] [--host ADDR] [--remote ORIGIN]... {serve,user,secret,chat} ...\n" +
  "       luxebots serve [--port PORT] [--host ADDR] [--open]\n" +
  "       luxebots user {add,remove,list} [name] [--admin]\n" +
  "       luxebots secret {list,set,drop} [name] [--no-check]\n" +
  "       luxebots chat [--port PORT] [--continue] [--model MODEL] [--effort EFFORT] [-p TEXT]";

export function formatHost(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

const OPTIONS = {
  port: { type: "string" },
  host: { type: "string" },
  remote: { type: "string", multiple: true },
  admin: { type: "boolean", default: false },
  continue: { type: "boolean", default: false },
  model: { type: "string" },
  effort: { type: "string" },
  print: { type: "string", short: "p" },
  "no-check": { type: "boolean", default: false },
  open: { type: "boolean", default: false },
  version: { type: "boolean", default: false },
  help: { type: "boolean", short: "h", default: false },
} as const;

const RIVAL_WAIT_MS: number = 3000;
const RIVAL_POLL_MS: number = 100;
const INTERRUPTED_EXIT_CODE: number = 130;

class UsageError extends Error {}

class StartRefused extends Error {}

const START_REFUSED_EXIT_CODE: number = 1;

export function compose(parts: Parts, options: ComposeOptions = {}): Composed {
  return composition().compose(parts, options);
}

export function editorToolsOf(value: string | undefined): EditorTools | undefined {
  if (value === undefined || value === "") return undefined;
  const mode: EditorTools | undefined = EDITOR_TOOLS.find((known) => known === value);
  if (mode === undefined) {
    throw new UsageError(invalidChoice("LUXEBOTS_EDITOR_TOOLS", value, EDITOR_TOOLS));
  }
  return mode;
}

function invalidChoice(argument: string, value: string, choices: readonly string[]): string {
  const listed: string = choices.map((choice) => `'${choice}'`).join(", ");
  return `${argument}: invalid choice: '${value}' (choose from ${listed})`;
}

function chosen<Choice extends string>(
  argument: string,
  value: string | undefined,
  choices: readonly Choice[],
): Choice {
  const choice: Choice | undefined = choices.find((known) => known === value);
  if (choice === undefined) {
    throw new UsageError(invalidChoice(argument, value ?? "", choices));
  }
  return choice;
}

const editorToolsFromEnv = (): EditorTools | undefined =>
  editorToolsOf(process.env.LUXEBOTS_EDITOR_TOOLS);

interface UserCommand {
  readonly action: string | undefined;
  readonly name: string | undefined;
  readonly isAdmin: boolean;
}

function addUser(users: Users, name: string, isAdmin: boolean): string {
  try {
    const key: string = users.add(name, { admin: isAdmin });
    return `${name}: ${key}\nShown once. It goes in \`apiKey\` of their VS Code model.`;
  } catch (error) {
    if (error instanceof InvalidValueError) throw new UsageError(error.message);
    throw error;
  }
}

function runUser(users: Users, command: UserCommand): string {
  const action = chosen("argument action", command.action, ["add", "remove", "list"]);
  if (action === "list") {
    return users
      .all()
      .map((user) => `${user.name}${user.admin ? " (admin)" : ""}`)
      .join("\n");
  }
  const { name } = command;
  if (!name) throw new UsageError(`user ${action} needs a name`);
  if (action === "remove") return users.remove(name) ? "removed" : `no user ${name}`;
  return addUser(users, name, command.isAdmin);
}

export interface SecretDeps {
  secrets: Secrets;
  input: Readable & Partial<Pick<NodeJS.ReadStream, "isTTY" | "setRawMode">>;
  output: Writable;
  errorOutput: Writable;
}

const CANCEL_KEY: string = "\u0003";
const ERASE_KEYS: readonly string[] = ["\u007f", "\b"];
const ENTER_KEYS: readonly string[] = ["\r", "\n"];

function promptHidden(input: SecretDeps["input"], err: Writable, label: string): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  let value: string = "";
  err.write(`${label}: `);
  input.setRawMode?.(true);
  input.resume();
  input.setEncoding("utf-8");
  const finish = (): void => {
    input.setRawMode?.(false);
    input.pause();
    input.off("data", onData);
    err.write("\n");
  };
  const onData = (chunk: string): void => {
    for (const character of chunk) {
      if (ENTER_KEYS.includes(character)) {
        finish();
        resolve(value);
        return;
      }
      if (character === CANCEL_KEY) {
        finish();
        reject(new Error("cancelled"));
        return;
      }
      value = ERASE_KEYS.includes(character) ? value.slice(0, -1) : value + character;
    }
  };
  input.on("data", onData);
  return promise;
}

function secretState(row: SecretRow): string {
  if (row.needsReset) return "needs to be set again";
  if (!row.set) return "not set";
  return `set, updated ${row.updatedAt || "-"}, verified ${row.verifiedAt ?? "-"}`;
}

function listSecrets({ secrets, output }: SecretDeps): number {
  const rows: SecretRow[] = secrets.list();
  const width: number = Math.max(...rows.map((row) => row.name.length));
  for (const row of rows) {
    output.write(`${row.name.padEnd(width)}  ${row.label}: ${secretState(row)}\n`);
  }
  return 0;
}

function assertKnownSecret(secrets: Secrets, name: string): void {
  try {
    secrets.knownOrThrow(name);
  } catch (error) {
    throw new UsageError(errorText(error));
  }
}

async function setSecret(
  name: string,
  options: { isChecked: boolean },
  dependencies: SecretDeps,
): Promise<number> {
  const { secrets, input, output, errorOutput } = dependencies;
  assertKnownSecret(secrets, name);
  try {
    const value: string = input.isTTY
      ? await promptHidden(input, errorOutput, name)
      : await readAll(input);
    await secrets.put(name, value.trim(), { check: options.isChecked });
  } catch (error) {
    errorOutput.write(`luxebots: ${errorText(error)}\n`);
    return 1;
  }
  const verified = secrets.list().find((row) => row.name === name)?.verifiedAt;
  output.write(`${name} set${verified ? " (checked)" : ""}\n`);
  return 0;
}

export async function runSecret(
  action: string | undefined,
  name: string | undefined,
  noCheck: boolean,
  dependencies: SecretDeps,
): Promise<number> {
  const command = chosen("argument action", action, ["list", "set", "drop"]);
  if (command === "list") return listSecrets(dependencies);
  if (!name) throw new UsageError(`secret ${command} needs a name`);
  if (command === "set") return setSecret(name, { isChecked: !noCheck }, dependencies);
  const { secrets, output } = dependencies;
  output.write(secrets.drop(name) ? `${name} dropped\n` : `${name} was not set\n`);
  return 0;
}

async function startOrEnd(app: App, server: Server): Promise<void> {
  try {
    await app.start();
  } catch (error) {
    await endApp(app, server);
    throw error;
  }
}

async function endApp(app: App, server: Server): Promise<void> {
  server.close();
  server.closeAllConnections();
  await app.stop();
}

async function listeningServer(
  app: App,
  port: number,
  host: string = DEFAULT_HOST,
): Promise<Server> {
  const server: Server = createServer(app.handler);
  const listening = Promise.withResolvers<void>();
  server.once("error", listening.reject);
  server.listen(port, host, listening.resolve);
  await listening.promise;
  server.off("error", listening.reject);
  server.on("error", (error) => console.error(error));
  return server;
}

async function bind(
  app: App,
  port: number,
  kind: ServerRecord["kind"],
  host: string = DEFAULT_HOST,
): Promise<Server> {
  const server: Server = await listeningServer(app, port, host);
  const address = server.address();
  const { pid } = process;
  const boundPort: number = typeof address === "object" && address ? address.port : port;
  try {
    await claimHome({ pid, port: boundPort, kind });
  } catch (error) {
    await endApp(app, server);
    throw error;
  }
  const drop = (): void => dropRecord(pid);
  process.once("exit", drop);
  server.once("close", () => {
    process.off("exit", drop);
    drop();
  });
  await startOrEnd(app, server);
  return server;
}

async function flushAndExit(code: number): Promise<never> {
  for (const out of [process.stdout, process.stderr]) {
    const flushed = Promise.withResolvers<void>();
    out.write("", () => flushed.resolve());
    await flushed.promise;
  }
  return process.exit(code);
}

function onSignals(stop: () => Promise<void>, code: number): () => void {
  let isLeaving: boolean = false;
  const leave = (): void => {
    if (isLeaving) return;
    isLeaving = true;
    void stop().then(() => process.exit(code));
  };
  const names = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const name of names) process.on(name, leave);
  return (): void => {
    for (const name of names) process.off(name, leave);
  };
}

async function listen(app: App, port: number, host: string = DEFAULT_HOST): Promise<Server> {
  const server: Server = await bind(app, port, "server", host);
  onSignals(async () => {
    await shutdown(server, () => app.stop());
    dropRecord(process.pid);
  }, 0);
  return server;
}

export interface ChatDeps {
  input: TerminalInput;
  output: Terminal;
  errorOutput: Writable;
  env: NodeJS.ProcessEnv;
  cwd: string;
  build: () => App | Promise<App>;
  accessKey: () => string | Promise<string>;
  fallbackPort?: number;
}

export interface ChatArgs {
  port?: number;
  resume: boolean;
  model?: string;
  effort?: string;
  print?: string;
}

type Probe =
  | { readonly found: "luxebots" }
  | { readonly found: "other"; readonly error: ApiError }
  | { readonly found: "nothing"; readonly error: unknown };

interface Target {
  readonly port: number;
  readonly repo: string;
  readonly key: string;
}

async function probeServer({ port, repo, key }: Target): Promise<Probe> {
  const { ApiError: ServerError, Client } = await import("./server/tui/client.ts");
  try {
    if (!(await holdsKey({ port, key }))) {
      return { found: "other", error: new ServerError(0, "it does not hold this home's key") };
    }
    const status = await new Client(`http://127.0.0.1:${port}`, repo, { key }).status();
    return typeof status?.project === "string"
      ? { found: "luxebots" }
      : { found: "other", error: new ServerError(0, "not luxebots") };
  } catch (error) {
    return error instanceof ServerError ? { found: "other", error } : { found: "nothing", error };
  }
}

async function rivalPort(
  target: Target,
  options: { isPortNamed: boolean },
): Promise<number | null> {
  const end: number = Date.now() + RIVAL_WAIT_MS;
  do {
    const live: ServerRecord | null = options.isPortNamed ? null : await liveRecord();
    if (live) return live.port;
    const probe: Probe = await probeServer(target);
    if (probe.found === "luxebots") return target.port;
    if (probe.found === "other") return null;
    await sleep(RIVAL_POLL_MS);
  } while (Date.now() < end);
  return null;
}

interface OwnApp {
  readonly app: App;
  readonly server: Server;
}

interface Joined {
  readonly port: number;
  readonly own: OwnApp | null;
  readonly key: string;
}

interface Attempt {
  readonly port: number;
  readonly own: OwnApp | null;
  readonly probe: Probe;
}

async function startOwnApp(
  args: ChatArgs,
  dependencies: ChatDeps,
  target: Target,
): Promise<Attempt | null> {
  const { port } = target;
  const { errorOutput } = dependencies;
  const elsewhere: ServerRecord | null = args.port === undefined ? null : await liveRecord();
  if (elsewhere !== null && elsewhere.port !== args.port) {
    errorOutput.write(
      `luxebots chat: this home is served on port ${elsewhere.port}: drop --port\n`,
    );
    return null;
  }
  await loadComposition();
  const app: App = await dependencies.build();
  try {
    const own: OwnApp = { app, server: await bind(app, port, "chat") };
    errorOutput.write(`luxebots chat: nothing answered on port ${port}: the app runs here\n`);
    return { port, own, probe: { found: "luxebots" } };
  } catch (error) {
    const other: number | null = await rivalPort(target, { isPortNamed: args.port !== undefined });
    if (other === null) {
      errorOutput.write(`luxebots chat: cannot listen on port ${port}: ${errorText(error)}\n`);
      return null;
    }
    return { port: other, own: null, probe: await probeServer({ ...target, port: other }) };
  }
}

function unreachableLine(port: number, probe: Exclude<Probe, { found: "luxebots" }>): string {
  if (probe.found === "nothing") {
    return `luxebots chat: cannot reach port ${port}: ${errorText(probe.error)}\n`;
  }
  return `luxebots chat: port ${port} is not this home's luxebots (${probe.error.message})\n`;
}

async function joinApp(
  args: ChatArgs,
  dependencies: ChatDeps,
  repo: string,
): Promise<Joined | null> {
  const [key, live] = await Promise.all([
    dependencies.accessKey(),
    args.port === undefined ? liveRecord() : null,
  ]);
  const port: number = args.port ?? live?.port ?? dependencies.fallbackPort ?? DEFAULT_PORT;
  const target: Target = { port, repo, key };
  const probe: Probe = await probeServer(target);
  const attempt: Attempt | null =
    probe.found === "nothing"
      ? await startOwnApp(args, dependencies, target)
      : { port, own: null, probe };
  if (attempt === null) return null;
  if (attempt.probe.found !== "luxebots") {
    dependencies.errorOutput.write(unreachableLine(attempt.port, attempt.probe));
    return null;
  }
  return { port: attempt.port, own: attempt.own, key };
}

async function stopOwnApp(own: OwnApp | null): Promise<void> {
  if (!own) return;
  await shutdown(own.server, () => own.app.stop());
  dropRecord(process.pid);
}

export async function chat(args: ChatArgs, dependencies: ChatDeps): Promise<number> {
  const repo: string = resolveReal(dependencies.cwd);
  const joined: Joined | null = await joinApp(args, dependencies, repo);
  if (joined === null) return 1;
  const stopServer = (): Promise<void> => stopOwnApp(joined.own);
  const offSignals: () => void = onSignals(stopServer, INTERRUPTED_EXIT_CODE);
  try {
    const { Client } = await import("./server/tui/client.ts");
    const { runChat } = await import("./server/tui/terminal_chat.ts");
    return await runChat({
      client: new Client(`http://127.0.0.1:${joined.port}`, repo, { key: joined.key }),
      input: dependencies.input,
      output: dependencies.output,
      errorOutput: dependencies.errorOutput,
      env: dependencies.env,
      model: args.model,
      effort: args.effort,
      resume: args.resume,
      print: args.print,
    });
  } finally {
    offSignals();
    await stopServer();
  }
}

export function chatApp(
  cwd: string,
  secrets: Secrets = Secrets.inHome(homeDir()),
  access: LocalAccess = LocalAccess.inStore(secrets),
): Composed {
  const parts: Parts = composition().chatParts({
    secrets,
    access,
    repo: cwd,
    editorTools: editorToolsFromEnv(),
  });
  return compose(parts, { light: true });
}

async function readAll(stream: Readable): Promise<string> {
  let text: string = "";
  for await (const chunk of stream.setEncoding("utf-8")) text += chunk;
  return text;
}

type ParsedArgs = ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>;
type Values = ParsedArgs["values"];

function parse(argv: string[]): ParsedArgs {
  try {
    return parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  } catch (error) {
    throw new UsageError(errorText(error));
  }
}

async function refuseBesideAnOlderVersion(root: string): Promise<void> {
  if (!holdsOlderFieldNames(root)) return;
  const older: ServerRecord | null = await recordOfOlderVersion();
  if (older === null) return;
  throw new StartRefused(
    `an older luxebots still works in this home: ${holder(older)}. Quit it first, then start again: its data is brought to this version's form at the next start`,
  );
}

function openedKey(root: string): Promise<KeyState> {
  return openSecretKey(root, accountKeyKeeper()).catch((error: unknown): KeyState => {
    return { key: null, locked: `the kept keys cannot be opened: ${errorText(error)}` };
  });
}

async function keyStateFor(root: string, opening: Promise<KeyState>): Promise<KeyState> {
  const opened: KeyState = await opening;
  if (opened.locked !== null) console.error(`luxebots: ${opened.locked}`);
  const isServedUnsealed: boolean =
    opened.key !== null && (await liveRecord()) !== null && !Secrets.inHome(root).isSealedOnDisk;
  return isServedUnsealed ? PLAIN_STORE : opened;
}

async function migratedSecrets(root: string, opening: Promise<KeyState>): Promise<Secrets> {
  await refuseBesideAnOlderVersion(root);
  migrateFieldNames(root);
  const opened: KeyState = await keyStateFor(root, opening);
  const secrets: Secrets = Secrets.inHome(root, opened);
  const migrated: Migrated = await migrateSecrets(root, secrets);
  if (opened.key === null) return secrets;
  const isNewlySealed: boolean = secrets.sealAtRest();
  if (!isNewlySealed && migrated.moved.length === 0 && migrated.renamed.length === 0)
    return secrets;
  const scrubbed: number = scrubPlainCopies(root, secrets.redactable());
  if (scrubbed > 0) {
    console.error(
      `luxebots: the kept keys are encrypted now, and were taken out of ${scrubbed} older copies in ${root}`,
    );
  }
  return secrets;
}

type SecretsOnce = () => Promise<Secrets>;

function secretsOnce(root: string): SecretsOnce {
  const opening: Promise<KeyState> = openedKey(root);
  let migrated: Promise<Secrets> | null = null;
  return (): Promise<Secrets> => {
    migrated ??= migratedSecrets(root, opening);
    return migrated;
  };
}

export type Announce = (accessKey: string) => void;

function announceToNobody(): void {}

interface Invocation {
  readonly values: Values;
  readonly rest: readonly string[];
  readonly port: number;
  readonly secrets: SecretsOnce;
  readonly announce: Announce;
}

async function chatCommand({ values, port, secrets }: Invocation): Promise<number> {
  const effort: string | undefined = values.effort;
  if (effort !== undefined && effort !== AUTO && asEffort(effort) === null) {
    throw new UsageError(invalidChoice("argument --effort", effort, [...EFFORTS, AUTO]));
  }
  let isOwned: boolean = false;
  let opened: Promise<LocalAccess> | null = null;
  const access = (): Promise<LocalAccess> => {
    opened ??= secrets().then((store: Secrets): LocalAccess => LocalAccess.inStore(store));
    return opened;
  };
  const code: number = await chat(
    {
      port: values.port === undefined ? undefined : port,
      resume: values.continue,
      model: values.model,
      effort,
      print: values.print ?? (process.stdin.isTTY ? undefined : await readAll(process.stdin)),
    },
    {
      input: process.stdin,
      output: process.stdout,
      errorOutput: process.stderr,
      env: process.env,
      cwd: process.cwd(),
      build: async (): Promise<App> => {
        isOwned = true;
        return chatApp(process.cwd(), await secrets(), await access()).app;
      },
      accessKey: async (): Promise<string> => (await access()).key,
    },
  );
  if (isOwned) await flushAndExit(code);
  return code;
}

interface ServeOptions {
  readonly port: number;
  readonly host: string;
  readonly isPageOpened: boolean;
}

function reportListenFailure(error: unknown, port: number): number {
  const isPortTaken: boolean = (error as NodeJS.ErrnoException).code === "EADDRINUSE";
  if (!isPortTaken && !(error instanceof ClaimError)) throw error;
  const why: string = isPortTaken
    ? `port ${port} is taken by another program: close it, or choose another port with --port`
    : errorText(error);
  console.error(`luxebots: ${why}`);
  return 1;
}

function joinRunning(live: ServerRecord, { isPageOpened }: ServeOptions): number {
  if (isPageOpened) {
    openBrowser(`http://127.0.0.1:${live.port}`);
    return 0;
  }
  console.error(`luxebots: this home is already served by ${holder(live)}`);
  return 1;
}

interface Served {
  readonly secrets: SecretsOnce;
  readonly parts: (secrets: Secrets) => Parts;
}

async function serve(served: Served, options: ServeOptions): Promise<number> {
  const { port, host, isPageOpened } = options;
  const live: ServerRecord | null = await liveRecord();
  if (live) return joinRunning(live, options);
  const [secrets] = await Promise.all([served.secrets(), loadComposition()]);
  const parts: Parts = served.parts(secrets);
  const { app } = compose(parts);
  const shownHost: string = formatHost(host);
  const browserHost: string = host === "0.0.0.0" || host === "::" ? DEFAULT_HOST : host;
  const what: string = parts.personal
    ? `repo ${resolveReal(parts.personal.repo)}`
    : "company server";
  console.log(`${what}\nhome ${homeDir()}\nhttp://${shownHost}:${port}`);
  if (parts.personal !== null) {
    const active = composition().effectiveRemote(
      new Settings(path.join(homeDir(), "settings.json")).remote(),
      parts.remoteOrigins ?? [],
    );
    if (active.on) {
      console.error(
        `luxebots: remote mobile access is ON for origins [${active.origins.join(", ")}] ` +
          "(E2E encrypted on /api/mobile/*; local routes remain loopback-only)",
      );
    }
  }
  try {
    await listen(app, port, host);
  } catch (error) {
    return reportListenFailure(error, port);
  }
  parts.luxebots?.();
  void parts.auth.cli.view();
  void parts.auth.loggedIn().catch((error: unknown) => console.error(error));
  if (isPageOpened) openBrowser(`http://${formatHost(browserHost)}:${port}`);
  return 0;
}

function hostOf(value: string | undefined): string {
  if (value === undefined) return DEFAULT_HOST;
  const trimmed: string = value.trim();
  if (trimmed === "") throw new UsageError("argument --host: cannot be empty");
  return trimmed;
}

function remoteOriginsOf(rawOrigins: readonly string[] | undefined): string[] {
  const origins: string[] = [];
  for (const raw of rawOrigins ?? []) {
    const valid: string | null = validRemoteOrigin(raw);
    if (valid === null) {
      throw new UsageError(
        `argument --remote: invalid origin '${raw}' (use https://..., http://localhost[:port], http://127.0.0.1[:port], http://[::1][:port], or *)`,
      );
    }
    origins.push(valid);
  }
  return origins;
}

const serveOptionsOf = ({ port, values }: Invocation): ServeOptions => ({
  port,
  host: hostOf(values.host),
  isPageOpened: values.open,
});

function servePersonal(invocation: Invocation): Promise<number> {
  const { secrets, values, announce } = invocation;
  if (values.open) {
    throw new UsageError(
      "--open is for luxebots serve: on this computer luxebots opens in its app",
    );
  }
  const remoteOrigins: string[] = remoteOriginsOf(values.remote);
  const parts = (opened: Secrets): Parts => {
    const access: LocalAccess = LocalAccess.inStore(opened);
    announce(access.key);
    return { ...composition().personalParts(opened, editorToolsFromEnv()), access, remoteOrigins };
  };
  return serve({ secrets, parts }, serveOptionsOf(invocation));
}

function serveCompany(invocation: Invocation): Promise<number> {
  const users: Users = usersOfHome();
  if (users.all().length === 0) {
    throw new UsageError("no users yet: luxebots user add <name> --admin");
  }
  const parts = (opened: Secrets): Parts =>
    composition().serverParts(users, opened, editorToolsFromEnv());
  return serve({ secrets: invocation.secrets, parts }, serveOptionsOf(invocation));
}

async function secretCommand({ rest, values, secrets }: Invocation): Promise<number> {
  return runSecret(rest[0], rest[1], values["no-check"], {
    secrets: await secrets(),
    input: process.stdin,
    output: process.stdout,
    errorOutput: process.stderr,
  });
}

const usersOfHome = (): Users => new Users(path.join(homeDir(), "users.json"));

const SUBCOMMANDS = ["serve", "user", "secret", "chat"] as const;
type Subcommand = (typeof SUBCOMMANDS)[number];

const RUNNERS: Record<Exclude<Subcommand, "user">, (invocation: Invocation) => Promise<number>> = {
  serve: serveCompany,
  secret: secretCommand,
  chat: chatCommand,
};

function portOf(value: string | undefined): number {
  const port: number = value === undefined ? DEFAULT_PORT : Number(value);
  if (!Number.isInteger(port)) {
    throw new UsageError(`argument --port: invalid int value: '${value}'`);
  }
  return port;
}

async function run(argv: string[], announce: Announce): Promise<number> {
  const { values, positionals } = parse(argv);
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  if (values.version) {
    console.log(`luxebots ${VERSION}`);
    return 0;
  }
  const [name, ...rest] = positionals;
  const command: Subcommand | null =
    name === undefined ? null : chosen("argument cmd", name, SUBCOMMANDS);
  const port: number = portOf(values.port);
  const sealed: string | null = sealHome();
  if (sealed) console.error(`luxebots: ${sealed}`);
  if (command === "user") {
    const user: UserCommand = { action: rest[0], name: rest[1], isAdmin: values.admin };
    console.log(runUser(usersOfHome(), user));
    return 0;
  }
  const runner = command === null ? servePersonal : RUNNERS[command];
  return runner({ values, rest, port, secrets: secretsOnce(homeDir()), announce });
}

export async function main(argv: string[], announce: Announce = announceToNobody): Promise<number> {
  process.env.NoDefaultCurrentDirectoryInExePath = "1";
  try {
    return await run(argv, announce);
  } catch (error) {
    if (error instanceof StartRefused) {
      console.error(`luxebots: ${error.message}`);
      return START_REFUSED_EXIT_CODE;
    }
    if (!(error instanceof UsageError)) throw error;
    console.error(`${USAGE}\nluxebots: error: ${error.message}`);
    return 2;
  }
}

function reportStopFailure(error: unknown): void {
  if (error instanceof Error && error.name === "TimeoutError") return;
  console.error(error);
}

export async function shutdown(
  server: Server,
  stop: () => Promise<void>,
  timeoutMs: number = CORE_STOP_MS,
): Promise<void> {
  server.close();
  server.closeAllConnections();
  await withTimeout(stop(), timeoutMs).catch(reportStopFailure);
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
else await loadComposition();
