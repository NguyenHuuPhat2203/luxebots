import { InvalidValueError } from "../std/errors.ts";
import { readJson, writeJson } from "../std/files.ts";
import { isRecord } from "../std/values.ts";
import { MAILBOX_ORDER, type MailboxConfig, type MailboxConfigs } from "./mailboxes.ts";
import type { McpServer } from "./source.ts";

export interface InboxConfig {
  mailboxes: MailboxConfigs;
  on: boolean;
  intervalS: number;
  digestAt: string;
  skip: string[];
  keepDays: number;
  mcp: McpServer;
}

const DEFAULT_INTERVAL_S: number = 300;
const DEFAULT_KEEP_DAYS: number = 30;
const DEFAULT_DIGEST_AT: string = "09:00";

interface LegacySettings {
  source?: "graph" | "mock" | "";
  clientId?: string;
  tenantId?: string;
  client_id?: string;
  tenant_id?: string;
  owner?: string;
}

type SavedSettings = Partial<Omit<InboxConfig, "mailboxes">> &
  LegacySettings & { mailboxes?: Partial<Record<string, Partial<MailboxConfig>>> };

const LEGACY_KEYS: readonly (keyof LegacySettings)[] = [
  "source",
  "clientId",
  "tenantId",
  "client_id",
  "tenant_id",
  "owner",
];

function settingsObject(value: unknown, file: string): SavedSettings {
  if (!isRecord(value)) throw new InvalidValueError(`${file}: not a JSON object`);
  return value as SavedSettings;
}

function legacyMailboxes(saved: SavedSettings): Partial<Record<string, Partial<MailboxConfig>>> {
  const { source, owner } = saved;
  const clientId: string | undefined = saved.clientId ?? saved.client_id;
  const tenantId: string | undefined = saved.tenantId ?? saved.tenant_id;
  if (source === "graph") return { outlook: { clientId, tenantId, owner } };
  if (source === "mock") return { mock: { owner } };
  return {};
}

function mailboxConfigs(named: Partial<Record<string, Partial<MailboxConfig>>>): MailboxConfigs {
  const configs: MailboxConfigs = {};
  for (const kind of MAILBOX_ORDER) {
    const given: Partial<MailboxConfig> | undefined = named[kind];
    if (!given) continue;
    configs[kind] = {
      clientId: given.clientId ?? "",
      tenantId: given.tenantId ?? "",
      owner: given.owner ?? "",
    };
  }
  return configs;
}

export function readInboxConfig(file: string): { config: InboxConfig; isLegacy: boolean } {
  const saved: SavedSettings = settingsObject(readJson<unknown>(file, {}), file);
  const rest: SavedSettings = { ...saved };
  for (const key of LEGACY_KEYS) delete rest[key];
  const config: InboxConfig = {
    on: true,
    intervalS: DEFAULT_INTERVAL_S,
    digestAt: DEFAULT_DIGEST_AT,
    skip: [],
    keepDays: DEFAULT_KEEP_DAYS,
    mcp: {},
    ...rest,
    mailboxes: mailboxConfigs(rest.mailboxes ?? legacyMailboxes(saved)),
  };
  return { config, isLegacy: LEGACY_KEYS.some((key) => key in saved) };
}

export function writeInboxConfig(file: string, config: InboxConfig): void {
  writeJson(file, config, { mode: 0o600 });
}
