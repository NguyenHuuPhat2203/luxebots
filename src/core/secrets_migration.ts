/**
 * Moves every credential an older luxebots kept in its own place into `<home>/secrets.json`
 * (`Secrets`), on each start, before anything reads one. Reversible: before a file is changed
 * it is copied into `<home>/pre-secrets/<time>/` (same paths), so a rollback is putting those
 * files back and running the previous version, which ignores `secrets.json`. Idempotent: a
 * value is moved only while the store lacks its name, an old place that holds nothing is not
 * touched, and nothing is copied when nothing changes. A value that cannot be read (a sealed one
 * of another OS user) is reported once, marked for the card, and its old file is left as it is.
 *
 * The old places: `anthropic_api_key`, `gemini_api_key` (sealed) and `.env` (`GEMINI_API_KEY`),
 * the token of each host in `git.json`, the token of `telegram.json`, `discord.json` and
 * `slack.json`, the Gmail client secret, the Slack webhook and the MCP headers and environment
 * of `inbox.json`, the sign-in caches `outlook.token`, `gmail.token` and `inbox.token` (sealed),
 * and the Slack webhook of each routine in `projects/<slug>/routines.json`. Names the store
 * itself once had (`RENAMED`) are moved to their new name first, `secrets.json` copied before.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { isFile } from "../std/compat.ts";
import { type Unseal, unseal } from "../std/seal.ts";
import { KNOWN, type Secrets } from "./secrets.ts";

type Json = Record<string, unknown>;

/** What one old file holds: the values it gives (by new name), the names it could not read, and how to take them out. */
interface Found {
  file: string;
  values: Record<string, string>;
  unreadable: string[];
  /** takes `names` (now in the store) out of the file */
  strip(names: string[]): void;
}

export interface Migrated {
  /** the names moved into the store */
  moved: string[];
  /** the old names of the store moved to their new one (`RENAMED`) */
  renamed: string[];
  /** the names whose old value could not be read */
  unreadable: string[];
  /** where the old files were copied; null: nothing changed */
  backup: string | null;
}

/** Names `secrets.json` once kept, and what each is called now. */
export const RENAMED: Readonly<Record<string, string>> = {
  "gemini.api_key": "google.api_key",
  "google.client_secret": "gmail.client_secret",
};

/** How the old files are indented, as their writers did. */
const INDENT = { git: 2, bot: 1, inbox: 1, routines: 1 } as const;

function readObject(file: string, report: (line: string) => void): Json | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf-8"));
    if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) return raw as Json;
  } catch {
    // reported below
  }
  report(`secrets: ${file} could not be read: its credentials are left where they are`);
  return null;
}

/** `file` rewritten as `edit` leaves its object. */
function rewrite(file: string, indent: number, edit: (obj: Json) => void): void {
  const obj = JSON.parse(readFileSync(file, "utf-8")) as Json;
  edit(obj);
  writeFileSync(file, `${JSON.stringify(obj, null, indent)}\n`, { encoding: "utf-8", mode: 0o600 });
}

const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim() !== "" ? v.trim() : null;

/** A file that is one secret: `read` gives it, deleting the file is the strip. */
function wholeFile(
  file: string,
  name: string,
  read: (raw: Buffer) => Promise<string | null>,
): () => Promise<Found | null> {
  return async () => {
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
  };
}

export async function migrateSecrets(
  home: string,
  secrets: Secrets,
  opts: { unseal?: Unseal; now?: Date; report?: (line: string) => void } = {},
): Promise<Migrated> {
  const open = opts.unseal ?? unseal;
  const report = opts.report ?? ((line) => console.error(line));
  const at = (...p: string[]) => path.join(home, ...p);
  const backup = at(
    "pre-secrets",
    new Date(opts.now ?? Date.now()).toISOString().replaceAll(":", "-"),
  );
  /** copies `file` into the backup, at its place under the home */
  const keep = (file: string) => {
    const to = path.join(backup, path.relative(home, file));
    mkdirSync(path.dirname(to), { recursive: true });
    cpSync(file, to);
  };

  // the store's own old names first: the old places below give their values by the new ones
  const stale = Object.keys(RENAMED).filter(
    (n) => secrets.get(n) !== null || secrets.needsReset(n),
  );
  if (stale.length > 0) keep(secrets.file);
  for (const from of stale) secrets.rename(from, RENAMED[from] as string);
  /** the text of a blob an older luxebots sealed (base64 of the sealed bytes, as its files kept it) */
  const sealedText = async (b64: string): Promise<string | null> =>
    text((await open(Buffer.from(b64.trim(), "base64"))).toString("utf-8"));

  const found: Found[] = [];
  const add = (f: Found | null) => void (f && found.push(f));

  add(
    await wholeFile(at("anthropic_api_key"), "anthropic.api_key", async (raw) =>
      text(raw.toString("utf-8")),
    )(),
  );
  add(
    await wholeFile(at("gemini_api_key"), "google.api_key", (raw) =>
      sealedText(raw.toString("utf-8")),
    )(),
  );

  // a `.env` line is read only when no sealed key was kept; the file is no longer read at all, so it goes too
  const env = at(".env");
  if (isFile(env)) {
    const key = text(parseEnv(readFileSync(env, "utf-8")).GEMINI_API_KEY);
    if (key !== null) {
      add({
        file: env,
        values: { "google.api_key": key },
        unreadable: [],
        strip: () => rmSync(env, { force: true }),
      });
    }
  }

  add(await gitHosts(at("git.json"), sealedText, report));
  for (const app of ["telegram", "discord", "slack"])
    add(chatToken(at(`${app}.json`), app, report));
  add(await inboxFile(at("inbox.json"), report));
  add(await signIn(at("outlook.token"), "outlook.oauth", open));
  add(await signIn(at("gmail.token"), "gmail.oauth", open));
  add(await legacyOutlook(at("inbox.json"), at("inbox.token"), at("outlook.token"), open));
  const projects = at("projects");
  for (const slug of existsSync(projects) ? readdirSync(projects) : []) {
    add(routines(path.join(projects, slug, "routines.json"), slug, report));
  }

  // the first file that holds a name gives its value
  const values: Record<string, string> = {};
  for (const f of found) for (const [n, v] of Object.entries(f.values)) values[n] ??= v;
  const unreadable: string[] = [];
  for (const f of found) {
    for (const name of f.unreadable) {
      if (secrets.get(name) !== null || secrets.needsReset(name) || name in values) continue;
      unreadable.push(name);
      report(
        `secrets: ${name} in ${f.file} cannot be read by this user (sealed for another): set it again; the old file is left as it is`,
      );
      secrets.markUnreadable(name);
    }
  }

  const changing = found.filter((f) => Object.keys(f.values).length > 0);
  if (changing.length === 0) {
    return { moved: [], renamed: stale, unreadable, backup: stale.length > 0 ? backup : null };
  }

  // expand: the copies come first, then the store, and only then the old files lose their secrets
  for (const f of changing) keep(f.file);
  const missing = Object.fromEntries(
    Object.entries(values).filter(([n]) => secrets.get(n) === null),
  );
  if (Object.keys(missing).length > 0) secrets.setAll(missing);
  for (const f of changing) f.strip(Object.keys(f.values).filter((n) => secrets.get(n) !== null));
  return { moved: Object.keys(missing), renamed: stale, unreadable, backup };
}

async function gitHosts(
  file: string,
  sealedText: (b64: string) => Promise<string | null>,
  report: (line: string) => void,
): Promise<Found | null> {
  if (!isFile(file)) return null;
  const obj = readObject(file, report);
  const hosts = obj?.hosts;
  if (typeof hosts !== "object" || hosts === null) return null;
  const values: Record<string, string> = {};
  const unreadable: string[] = [];
  for (const [provider, entry] of Object.entries(hosts as Json)) {
    const name = `${provider}.token`;
    if (!(name in KNOWN) || typeof entry !== "object" || entry === null) continue;
    const e = entry as Json;
    if (text(e.sealed) !== null) {
      try {
        const token = await sealedText(e.sealed as string);
        if (token !== null) values[name] = token;
        else unreadable.push(name);
      } catch {
        unreadable.push(name);
      }
    } else if (text(e.token) !== null) {
      values[name] = text(e.token) as string;
    }
  }
  if (Object.keys(values).length === 0 && unreadable.length === 0) return null;
  return {
    file,
    values,
    unreadable,
    strip: (names) =>
      rewrite(file, INDENT.git, (o) => {
        for (const name of names) {
          const e = (o.hosts as Record<string, Json>)[name.split(".")[0]];
          delete e.sealed;
          delete e.token;
        }
      }),
  };
}

/** `<app>.json`'s `token`: one word, or Slack's two (app-level and bot, in either order). */
function chatToken(file: string, app: string, report: (line: string) => void): Found | null {
  if (!isFile(file)) return null;
  const token = text(readObject(file, report)?.token);
  if (token === null) return null;
  const words = token.split(/\s+/);
  const values: Record<string, string> =
    app === "slack"
      ? {
          ...(words.find((w) => w.startsWith("xapp-"))
            ? { "slack.app_token": words.find((w) => w.startsWith("xapp-")) as string }
            : {}),
          ...(words.find((w) => w.startsWith("xoxb-"))
            ? { "slack.bot_token": words.find((w) => w.startsWith("xoxb-")) as string }
            : {}),
        }
      : { [`${app}.token`]: token };
  if (Object.keys(values).length === 0) return null;
  return {
    file,
    values,
    unreadable: [],
    strip: () => rewrite(file, INDENT.bot, (o) => void delete o.token),
  };
}

/** `inbox.json`: the Gmail client secret, the Slack webhook, and the MCP server's headers and environment. */
async function inboxFile(file: string, report: (line: string) => void): Promise<Found | null> {
  if (!isFile(file)) return null;
  const obj = readObject(file, report);
  if (obj === null) return null;
  const values: Record<string, string> = {};
  const gmail = (obj.mailboxes as Record<string, Json> | undefined)?.gmail;
  const secret = text(gmail?.client_secret);
  if (secret !== null) values["gmail.client_secret"] = secret;
  const slack = text(obj.slack);
  if (slack !== null) values["inbox.slack_webhook"] = slack;
  const mcp = obj.mcp as Json | undefined;
  for (const [key, name] of [
    ["headers", "inbox.mcp_headers"],
    ["env", "inbox.mcp_env"],
  ] as const) {
    const map = mcp?.[key];
    if (typeof map === "object" && map !== null && Object.keys(map).length > 0) {
      values[name] = JSON.stringify(map);
    }
  }
  if (Object.keys(values).length === 0) return null;
  return {
    file,
    values,
    unreadable: [],
    strip: (names) =>
      rewrite(file, INDENT.inbox, (o) => {
        const has = (n: string) => names.includes(n);
        if (has("gmail.client_secret")) {
          delete (o.mailboxes as Record<string, Json>).gmail.client_secret;
        }
        if (has("inbox.slack_webhook")) delete o.slack;
        const m = o.mcp as Json;
        if (has("inbox.mcp_headers")) delete m.headers;
        if (has("inbox.mcp_env")) delete m.env;
      }),
  };
}

/** A sealed sign-in cache: the file is the JSON of the cache, sealed for this OS user. */
async function signIn(file: string, name: string, open: Unseal): Promise<Found | null> {
  return wholeFile(file, name, async (raw) => {
    const value = (await open(raw)).toString("utf-8");
    JSON.parse(value); // a cache that is no JSON is no cache
    return value;
  })();
}

/** Outlook's cache was `inbox.token` while `inbox.json` was still the one-mailbox shape of before Gmail. */
async function legacyOutlook(
  config: string,
  old: string,
  current: string,
  open: Unseal,
): Promise<Found | null> {
  if (isFile(current) || !isFile(old) || !isFile(config)) return null;
  const saved = readObject(config, () => {});
  if (saved === null || saved.mailboxes !== undefined || saved.source !== "graph") return null;
  return signIn(old, "outlook.oauth", open);
}

/** The Slack webhook of each routine of one project. */
function routines(file: string, slug: string, report: (line: string) => void): Found | null {
  if (!isFile(file)) return null;
  let items: unknown;
  try {
    items = JSON.parse(readFileSync(file, "utf-8"));
  } catch {
    report(`secrets: ${file} could not be read: its credentials are left where they are`);
    return null;
  }
  if (!Array.isArray(items)) return null;
  const values: Record<string, string> = {};
  for (const r of items as Json[]) {
    const url = text(r?.slack);
    if (url !== null && text(r.id) !== null) values[`routines.slack_webhook:${slug}:${r.id}`] = url;
  }
  if (Object.keys(values).length === 0) return null;
  return {
    file,
    values,
    unreadable: [],
    strip: (names) => {
      const raw = JSON.parse(readFileSync(file, "utf-8")) as Json[];
      for (const r of raw) {
        if (r.slack === "" || names.includes(`routines.slack_webhook:${slug}:${r.id}`))
          delete r.slack;
      }
      writeFileSync(file, JSON.stringify(raw, null, INDENT.routines), "utf-8");
    },
  };
}
