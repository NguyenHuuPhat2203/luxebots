import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { isFile, readJson, writeJson } from "../std/compat.ts";
import { type Unseal, unseal } from "../std/seal.ts";
import { isJsonObject, type JsonObject } from "../std/stored_files.ts";
import { KNOWN, type Secrets } from "./secrets.ts";

type Report = (line: string) => void;

interface OldPlace {
  readonly file: string;
  readonly values: Record<string, string>;
  readonly unreadable: readonly string[];
  strip(names: readonly string[]): void;
}

export interface Migrated {
  moved: string[];
  renamed: string[];
  unreadable: string[];
  backup: string | null;
}

interface MigrationOptions {
  readonly unseal?: Unseal;
  readonly now?: Date;
  readonly report?: Report;
}

interface Readers {
  readonly unsealBlob: Unseal;
  readonly report: Report;
}

export const RENAMED: Readonly<Record<string, string>> = {
  "gemini.api_key": "google.api_key",
  "google.client_secret": "gmail.client_secret",
};

const CHAT_APPS: readonly string[] = ["telegram", "discord", "slack"];

const SECRET_FILE_MODE: number = 0o600;

function reportUnreadableFile(file: string, report: Report): void {
  report(`secrets: ${file} could not be read: its credentials are left where they are`);
}

function parsedFile(file: string): unknown {
  try {
    return readJson<unknown>(file, null);
  } catch {
    return undefined;
  }
}

function readObject(file: string, report: Report): JsonObject | null {
  const contents = parsedFile(file);
  if (isJsonObject(contents)) return contents;
  reportUnreadableFile(file, report);
  return null;
}

function rewriteObject(file: string, edit: (contents: JsonObject) => void): void {
  const contents = readJson<unknown>(file, null);
  if (!isJsonObject(contents)) return;
  edit(contents);
  writeJson(file, contents, { mode: SECRET_FILE_MODE });
}

function trimmedText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function fieldOf(value: unknown, field: string): unknown {
  return isJsonObject(value) ? value[field] : undefined;
}

async function sealedText(base64: string, unsealBlob: Unseal): Promise<string | null> {
  const opened = await unsealBlob(Buffer.from(base64.trim(), "base64"));
  return trimmedText(opened.toString("utf-8"));
}

async function wholeFile(
  file: string,
  name: string,
  read: (contents: Buffer) => Promise<string | null>,
): Promise<OldPlace | null> {
  if (!isFile(file)) return null;
  let value: string | null = null;
  try {
    value = await read(readFileSync(file));
  } catch {
    return { file, values: {}, unreadable: [name], strip: () => {} };
  }
  if (value === null) return null;
  return {
    file,
    values: { [name]: value },
    unreadable: [],
    strip: () => rmSync(file, { force: true }),
  };
}

function envFile(file: string): OldPlace | null {
  if (!isFile(file)) return null;
  const key = trimmedText(parseEnv(readFileSync(file, "utf-8")).GEMINI_API_KEY);
  if (key === null) return null;
  return {
    file,
    values: { "google.api_key": key },
    unreadable: [],
    strip: () => rmSync(file, { force: true }),
  };
}

interface HostToken {
  readonly value: string | null;
  readonly unreadable: boolean;
}

async function hostToken(entry: JsonObject, unsealBlob: Unseal): Promise<HostToken> {
  const sealed = trimmedText(entry.sealed);
  if (sealed === null) return { value: trimmedText(entry.token), unreadable: false };
  try {
    const value = await sealedText(sealed, unsealBlob);
    return { value, unreadable: value === null };
  } catch {
    return { value: null, unreadable: true };
  }
}

function stripHostTokens(file: string, names: readonly string[]): void {
  rewriteObject(file, (contents) => {
    for (const name of names) {
      const entry = fieldOf(contents.hosts, name.split(".")[0]);
      if (!isJsonObject(entry)) continue;
      delete entry.sealed;
      delete entry.token;
    }
  });
}

async function gitHosts(file: string, { unsealBlob, report }: Readers): Promise<OldPlace | null> {
  if (!isFile(file)) return null;
  const hosts = readObject(file, report)?.hosts;
  if (!isJsonObject(hosts)) return null;
  const values: Record<string, string> = {};
  const unreadable: string[] = [];
  for (const [provider, entry] of Object.entries(hosts)) {
    const name = `${provider}.token`;
    if (!(name in KNOWN) || !isJsonObject(entry)) continue;
    const token = await hostToken(entry, unsealBlob);
    if (token.value !== null) values[name] = token.value;
    if (token.unreadable) unreadable.push(name);
  }
  if (Object.keys(values).length === 0 && unreadable.length === 0) return null;
  return {
    file,
    values,
    unreadable,
    strip: (names: readonly string[]): void => stripHostTokens(file, names),
  };
}

function slackTokens(token: string): Record<string, string> {
  const words = token.split(/\s+/);
  const appToken = words.find((word) => word.startsWith("xapp-"));
  const botToken = words.find((word) => word.startsWith("xoxb-"));
  return {
    ...(appToken ? { "slack.app_token": appToken } : {}),
    ...(botToken ? { "slack.bot_token": botToken } : {}),
  };
}

function chatToken(file: string, app: string, report: Report): OldPlace | null {
  if (!isFile(file)) return null;
  const token = trimmedText(readObject(file, report)?.token);
  if (token === null) return null;
  const values: Record<string, string> =
    app === "slack" ? slackTokens(token) : { [`${app}.token`]: token };
  if (Object.keys(values).length === 0) return null;
  return {
    file,
    values,
    unreadable: [],
    strip: () => rewriteObject(file, (contents) => void delete contents.token),
  };
}

interface InboxField {
  readonly name: string;
  readonly path: readonly string[];
  readonly read: (value: unknown) => string | null;
}

function jsonOfFilledObject(value: unknown): string | null {
  return isJsonObject(value) && Object.keys(value).length > 0 ? JSON.stringify(value) : null;
}

const INBOX_FIELDS: readonly InboxField[] = [
  {
    name: "gmail.client_secret",
    path: ["mailboxes", "gmail", "client_secret"],
    read: trimmedText,
  },
  { name: "inbox.slack_webhook", path: ["slack"], read: trimmedText },
  { name: "inbox.mcp_headers", path: ["mcp", "headers"], read: jsonOfFilledObject },
  { name: "inbox.mcp_env", path: ["mcp", "env"], read: jsonOfFilledObject },
];

function stripInbox(file: string, names: readonly string[]): void {
  rewriteObject(file, (contents) => {
    for (const field of INBOX_FIELDS.filter((candidate) => names.includes(candidate.name))) {
      const owner = field.path.slice(0, -1).reduce<unknown>(fieldOf, contents);
      if (isJsonObject(owner)) delete owner[field.path[field.path.length - 1]];
    }
  });
}

function inboxFile(file: string, report: Report): OldPlace | null {
  if (!isFile(file)) return null;
  const contents = readObject(file, report);
  if (contents === null) return null;
  const values: Record<string, string> = {};
  for (const field of INBOX_FIELDS) {
    const value = field.read(field.path.reduce<unknown>(fieldOf, contents));
    if (value !== null) values[field.name] = value;
  }
  if (Object.keys(values).length === 0) return null;
  return {
    file,
    values,
    unreadable: [],
    strip: (names: readonly string[]): void => stripInbox(file, names),
  };
}

async function signIn(file: string, name: string, unsealBlob: Unseal): Promise<OldPlace | null> {
  return wholeFile(file, name, async (contents) => {
    const cache = (await unsealBlob(contents)).toString("utf-8");
    JSON.parse(cache);
    return cache;
  });
}

async function singleMailboxOutlook(home: string, unsealBlob: Unseal): Promise<OldPlace | null> {
  const config = path.join(home, "inbox.json");
  const oldCache = path.join(home, "inbox.token");
  if (isFile(path.join(home, "outlook.token")) || !isFile(oldCache) || !isFile(config)) return null;
  const saved = readObject(config, () => {});
  if (saved === null || saved.mailboxes !== undefined || saved.source !== "graph") return null;
  return signIn(oldCache, "outlook.oauth", unsealBlob);
}

function routineSecretName(slug: string, routine: unknown): string {
  return `routines.slack_webhook:${slug}:${fieldOf(routine, "id")}`;
}

function stripRoutines(file: string, slug: string, names: readonly string[]): void {
  const routines = readJson<unknown>(file, null);
  if (!Array.isArray(routines)) return;
  for (const routine of routines) {
    if (!isJsonObject(routine)) continue;
    if (routine.slack === "" || names.includes(routineSecretName(slug, routine))) {
      delete routine.slack;
    }
  }
  writeJson(file, routines, { mode: SECRET_FILE_MODE });
}

function routinesFile(file: string, slug: string, report: Report): OldPlace | null {
  if (!isFile(file)) return null;
  const routines = parsedFile(file);
  if (routines === undefined) reportUnreadableFile(file, report);
  if (!Array.isArray(routines)) return null;
  const values: Record<string, string> = {};
  for (const routine of routines) {
    const url = trimmedText(fieldOf(routine, "slack"));
    if (url !== null && trimmedText(fieldOf(routine, "id")) !== null) {
      values[routineSecretName(slug, routine)] = url;
    }
  }
  if (Object.keys(values).length === 0) return null;
  return {
    file,
    values,
    unreadable: [],
    strip: (names: readonly string[]): void => stripRoutines(file, slug, names),
  };
}

function routinesOfProjects(home: string, report: Report): (OldPlace | null)[] {
  const projects = path.join(home, "projects");
  if (!existsSync(projects)) return [];
  return readdirSync(projects).map((slug) =>
    routinesFile(path.join(projects, slug, "routines.json"), slug, report),
  );
}

async function findOldPlaces(home: string, readers: Readers): Promise<OldPlace[]> {
  const { unsealBlob, report } = readers;
  const inHome = (name: string): string => path.join(home, name);
  const places: (OldPlace | null)[] = [
    await wholeFile(inHome("anthropic_api_key"), "anthropic.api_key", async (contents) =>
      trimmedText(contents.toString("utf-8")),
    ),
    await wholeFile(inHome("gemini_api_key"), "google.api_key", (contents) =>
      sealedText(contents.toString("utf-8"), unsealBlob),
    ),
    envFile(inHome(".env")),
    await gitHosts(inHome("git.json"), readers),
    ...CHAT_APPS.map((app) => chatToken(inHome(`${app}.json`), app, report)),
    inboxFile(inHome("inbox.json"), report),
    await signIn(inHome("outlook.token"), "outlook.oauth", unsealBlob),
    await signIn(inHome("gmail.token"), "gmail.oauth", unsealBlob),
    await singleMailboxOutlook(home, unsealBlob),
    ...routinesOfProjects(home, report),
  ];
  return places.filter((place) => place !== null);
}

function markUnreadable(places: readonly OldPlace[], secrets: Secrets, report: Report): string[] {
  const found = new Set(places.flatMap((place) => Object.keys(place.values)));
  const marked: string[] = [];
  for (const place of places) {
    for (const name of place.unreadable) {
      if (secrets.has(name) || secrets.needsReset(name) || found.has(name)) continue;
      marked.push(name);
      report(
        `secrets: ${name} in ${place.file} cannot be read by this user (sealed for another): set it again; the old file is left as it is`,
      );
      secrets.markUnreadable(name);
    }
  }
  return marked;
}

function firstValues(places: readonly OldPlace[]): Record<string, string> {
  const values: Record<string, string> = {};
  for (const place of places) {
    for (const [name, value] of Object.entries(place.values)) values[name] ??= value;
  }
  return values;
}

function storeMissing(secrets: Secrets, values: Record<string, string>): string[] {
  const missing = Object.fromEntries(Object.entries(values).filter(([name]) => !secrets.has(name)));
  const names = Object.keys(missing);
  if (names.length > 0) secrets.setAll(missing);
  return names;
}

function backUp(file: string, home: string, backupFolder: string): void {
  const copy = path.join(backupFolder, path.relative(home, file));
  mkdirSync(path.dirname(copy), { recursive: true });
  cpSync(file, copy);
}

function renameStoreNames(secrets: Secrets, home: string, backupFolder: string): string[] {
  const renamed = Object.keys(RENAMED).filter(
    (name) => secrets.has(name) || secrets.needsReset(name),
  );
  if (renamed.length > 0) backUp(secrets.file, home, backupFolder);
  for (const name of renamed) secrets.rename(name, RENAMED[name]);
  return renamed;
}

export async function migrateSecrets(
  home: string,
  secrets: Secrets,
  options: MigrationOptions = {},
): Promise<Migrated> {
  const unsealBlob = options.unseal ?? unseal;
  const report: Report = options.report ?? ((line: string): void => console.error(line));
  const stamp = new Date(options.now ?? Date.now()).toISOString().replaceAll(":", "-");
  const backupFolder = path.join(home, "pre-secrets", stamp);

  const renamed = renameStoreNames(secrets, home, backupFolder);
  const places = await findOldPlaces(home, { unsealBlob, report });
  const unreadable = markUnreadable(places, secrets, report);

  const changing = places.filter((place) => Object.keys(place.values).length > 0);
  if (changing.length === 0) {
    const backup = renamed.length > 0 ? backupFolder : null;
    return { moved: [], renamed, unreadable, backup };
  }
  for (const place of changing) backUp(place.file, home, backupFolder);
  const moved = storeMissing(secrets, firstValues(changing));
  for (const place of changing) {
    place.strip(Object.keys(place.values).filter((name) => secrets.has(name)));
  }
  return { moved, renamed, unreadable, backup: backupFolder };
}
