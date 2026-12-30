import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const FORMAT_FILE: string = "data-format";
const CAMEL_CASE_FORMAT: number = 2;
const BACKUP_FOLDER: string = "pre-field-names";
const HOME_JSON_FILES: readonly string[] = ["git.json", "secrets.json", "inbox.json"];
const PROJECT_JSON_FILES: readonly string[] = ["routines.json", "queue.json"];
const LEGACY_CHANNEL_FIELD: string = "feature_id";
const TOOL_INPUT_FIELD: string = "input";
const UNTOUCHED_FIELDS: ReadonlySet<string> = new Set(["env", "headers", "args", "mcp"]);

const FIELD_NAMES: ReadonlyMap<string, string> = new Map([
  ["acceptance_criteria", "acceptanceCriteria"],
  ["after_edits", "afterEdits"],
  ["all_day", "allDay"],
  ["allowed_domains", "allowedDomains"],
  ["author_id", "authorId"],
  ["auto_approve_change", "autoApproveChange"],
  ["avg_cost_usd", "avgCostUsd"],
  ["background_id", "backgroundId"],
  ["base_url", "baseUrl"],
  ["before_stop", "beforeStop"],
  ["before_write", "beforeWrite"],
  ["block_confidence", "blockConfidence"],
  ["block_priority", "blockPriority"],
  ["by_checks", "byChecks"],
  ["by_human", "byHuman"],
  ["cache_read", "cacheRead"],
  ["cache_ttl", "cacheTtl"],
  ["cache_write", "cacheWrite"],
  ["cache_write_1h", "cacheWrite1h"],
  ["can_use_tool", "canUseTool"],
  ["changes_approved", "changesApproved"],
  ["changes_sent_back", "changesSentBack"],
  ["check_failed", "checkFailed"],
  ["check_rounds", "checkRounds"],
  ["claude_code", "claudeCode"],
  ["client_id", "clientId"],
  ["closed_at", "closedAt"],
  ["context_tokens", "contextTokens"],
  ["context_window", "contextWindow"],
  ["cost_per_approved", "costPerApproved"],
  ["cost_per_change", "costPerChange"],
  ["cost_usd", "costUsd"],
  ["created_at", "createdAt"],
  ["denied_commands", "deniedCommands"],
  ["depends_on", "dependsOn"],
  ["deployed_means", "deployedMeans"],
  ["digest_at", "digestAt"],
  ["done_tasks", "doneTasks"],
  ["duration_ms", "durationMs"],
  ["exit_code", "exitCode"],
  ["exit_note", "exitNote"],
  ["failed_checks", "failedChecks"],
  ["feature_id", "featureId"],
  ["findings_by", "findingsBy"],
  ["first_answers", "firstAnswers"],
  ["fix_plans", "fixPlans"],
  ["fix_round", "fixRound"],
  ["fix_rounds", "fixRounds"],
  ["follow_ups", "followUps"],
  ["from_line", "fromLine"],
  ["hold_rules", "holdRules"],
  ["hour_net", "hourNet"],
  ["http_status", "httpStatus"],
  ["interval_s", "intervalS"],
  ["is_error", "isError"],
  ["keep_days", "keepDays"],
  ["last_report", "lastReport"],
  ["last_run", "lastRun"],
  ["last_tool", "lastTool"],
  ["logged_in", "loggedIn"],
  ["max_budget_usd", "maxBudgetUsd"],
  ["max_calls", "maxCalls"],
  ["max_check_rounds", "maxCheckRounds"],
  ["max_cost_usd", "maxCostUsd"],
  ["max_files", "maxFiles"],
  ["max_fix_rounds", "maxFixRounds"],
  ["media_type", "mediaType"],
  ["median_s", "medianS"],
  ["merge_commit", "mergeCommit"],
  ["merged_at", "mergedAt"],
  ["merged_by", "mergedBy"],
  ["needs_reply", "needsReply"],
  ["needs_reset", "needsReset"],
  ["next_run", "nextRun"],
  ["on_control", "onControl"],
  ["on_delivered", "onDelivered"],
  ["opened_at", "openedAt"],
  ["output_schema", "outputSchema"],
  ["output_tokens", "outputTokens"],
  ["poll_interval_s", "pollIntervalS"],
  ["project_path", "projectPath"],
  ["rate_limit", "rateLimit"],
  ["read_only", "readOnly"],
  ["read_root", "readRoot"],
  ["replaced_by", "replacedBy"],
  ["resets_at", "resetsAt"],
  ["retry_backoff_s", "retryBackoffS"],
  ["secret_set", "secretSet"],
  ["sent_back", "sentBack"],
  ["session_id", "sessionId"],
  ["setup_timeout", "setupTimeout"],
  ["signed_first_pct", "signedFirstPct"],
  ["spent_today", "spentToday"],
  ["system_prompt", "systemPrompt"],
  ["task_id", "taskId"],
  ["task_type", "taskType"],
  ["tenant_id", "tenantId"],
  ["timed_out_ms", "timedOutMs"],
  ["tool_uses", "toolUses"],
  ["total_lines", "totalLines"],
  ["total_tokens", "totalTokens"],
  ["updated_at", "updatedAt"],
  ["user_stories", "userStories"],
  ["verified_at", "verifiedAt"],
  ["watch_shell", "watchShell"],
  ["without_human", "withoutHuman"],
]);

interface JsonColumn {
  readonly database: string;
  readonly table: string;
  readonly column: string;
}

const JSON_COLUMNS: readonly JsonColumn[] = [
  { database: "events.db", table: "events", column: "payload" },
  { database: "events.db", table: "log", column: "msg" },
  { database: "events.db", table: "changes", column: "files" },
  { database: "events.db", table: "changes", column: "held" },
  { database: "events.db", table: "changes", column: "hints" },
  { database: "events.db", table: "changes", column: "rounds" },
  { database: "memory.db", table: "fact", column: "retiring" },
];

export interface FieldNamesReport {
  readonly changedFiles: readonly string[];
  readonly changedRows: number;
  readonly backupFolder: string | null;
}

type JsonObject = Record<string, unknown>;

const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function holdsToolArguments(fieldName: string, owner: JsonObject): boolean {
  if (fieldName !== TOOL_INPUT_FIELD) return false;
  return owner.type !== "trace" || owner.kind === "tool_use";
}

export function withCamelCaseFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withCamelCaseFields);
  if (!isJsonObject(value)) return value;
  const renamed: JsonObject = {};
  for (const [fieldName, fieldValue] of Object.entries(value)) {
    const keepsItsContent: boolean =
      UNTOUCHED_FIELDS.has(fieldName) || holdsToolArguments(fieldName, value);
    renamed[FIELD_NAMES.get(fieldName) ?? fieldName] = keepsItsContent
      ? fieldValue
      : withCamelCaseFields(fieldValue);
  }
  return renamed;
}

function logMessageWithCamelCaseFields(message: unknown): unknown {
  if (!isJsonObject(message) || !(LEGACY_CHANNEL_FIELD in message)) {
    return withCamelCaseFields(message);
  }
  const { [LEGACY_CHANNEL_FIELD]: channel, ...rest } = message;
  return withCamelCaseFields({ ...rest, channel });
}

function parsedOrUndefined(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

class Backup {
  private readonly homeFolder: string;
  private readonly folder: string;
  private used: boolean = false;

  constructor(homeFolder: string, now: Date) {
    this.homeFolder = homeFolder;
    const stamp: string = now.toISOString().replace(/[:.]/g, "-");
    this.folder = path.join(homeFolder, BACKUP_FOLDER, stamp);
  }

  keep(file: string): void {
    const copy: string = path.join(this.folder, path.relative(this.homeFolder, file));
    mkdirSync(path.dirname(copy), { recursive: true });
    copyFileSync(file, copy);
    this.used = true;
  }

  folderIfUsed(): string | null {
    return this.used ? this.folder : null;
  }
}

function replaceFile(file: string, text: string): void {
  const temporaryFile: string = `${file}.field-names.tmp`;
  writeFileSync(temporaryFile, text, { encoding: "utf-8", mode: statSync(file).mode });
  renameSync(temporaryFile, file);
}

function migrateJsonFile(file: string, backup: Backup): boolean {
  if (!existsSync(file)) return false;
  const text: string = readFileSync(file, "utf-8");
  const parsed: unknown = parsedOrUndefined(text);
  if (parsed === undefined) return false;
  const migrated: string = `${JSON.stringify(withCamelCaseFields(parsed), null, 2)}\n`;
  if (JSON.stringify(parsed) === JSON.stringify(JSON.parse(migrated))) return false;
  backup.keep(file);
  replaceFile(file, migrated);
  return true;
}

interface PendingRow {
  readonly target: JsonColumn;
  readonly rowId: number;
  readonly json: string;
}

function tableExists(database: DatabaseSync, table: string): boolean {
  const found: unknown = database
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table);
  return found !== undefined;
}

function pendingRows(database: DatabaseSync, target: JsonColumn): PendingRow[] {
  if (!tableExists(database, target.table)) return [];
  const rows = database
    .prepare(`SELECT rowid AS rowId, ${target.column} AS json FROM ${target.table}`)
    .all() as { rowId: number; json: string | null }[];
  const convert: (value: unknown) => unknown =
    target.table === "log" ? logMessageWithCamelCaseFields : withCamelCaseFields;
  const pending: PendingRow[] = [];
  for (const row of rows) {
    if (row.json === null || !row.json.includes("_")) continue;
    const parsed: unknown = parsedOrUndefined(row.json);
    if (parsed === undefined) continue;
    const migrated: string = JSON.stringify(convert(parsed));
    if (migrated !== JSON.stringify(parsed))
      pending.push({ target, rowId: row.rowId, json: migrated });
  }
  return pending;
}

function migrateDatabase(file: string, backup: Backup): number {
  if (!existsSync(file)) return 0;
  const database: DatabaseSync = new DatabaseSync(file);
  try {
    const pending: PendingRow[] = JSON_COLUMNS.filter(
      (target: JsonColumn): boolean => target.database === path.basename(file),
    ).flatMap((target: JsonColumn): PendingRow[] => pendingRows(database, target));
    if (pending.length === 0) return 0;
    backup.keep(file);
    database.exec("BEGIN");
    try {
      for (const row of pending) {
        database
          .prepare(`UPDATE ${row.target.table} SET ${row.target.column} = ? WHERE rowid = ?`)
          .run(row.json, row.rowId);
      }
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    return pending.length;
  } finally {
    database.close();
  }
}

function subfolders(folder: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry): boolean => entry.isDirectory())
    .map((entry): string => path.join(folder, entry.name));
}

function projectFolders(homeFolder: string): string[] {
  const ofUsers: string[] = subfolders(path.join(homeFolder, "users")).flatMap(
    (userFolder: string): string[] => subfolders(path.join(userFolder, "projects")),
  );
  return [...subfolders(path.join(homeFolder, "projects")), ...ofUsers];
}

function recordedFormat(homeFolder: string): number {
  const file: string = path.join(homeFolder, FORMAT_FILE);
  return existsSync(file) ? Number(readFileSync(file, "utf-8").trim()) : 0;
}

export function holdsOlderFieldNames(homeFolder: string): boolean {
  return existsSync(homeFolder) && recordedFormat(homeFolder) < CAMEL_CASE_FORMAT;
}

export function migrateFieldNames(
  homeFolder: string,
  now: () => Date = (): Date => new Date(),
): FieldNamesReport {
  const untouched: FieldNamesReport = { changedFiles: [], changedRows: 0, backupFolder: null };
  if (!existsSync(homeFolder) || recordedFormat(homeFolder) >= CAMEL_CASE_FORMAT) return untouched;
  const backup: Backup = new Backup(homeFolder, now());
  const changedFiles: string[] = [];
  let changedRows: number = 0;
  const jsonFiles: string[] = [
    ...HOME_JSON_FILES.map((name: string): string => path.join(homeFolder, name)),
    ...projectFolders(homeFolder).flatMap((folder: string): string[] =>
      PROJECT_JSON_FILES.map((name: string): string => path.join(folder, name)),
    ),
  ];
  for (const file of jsonFiles) if (migrateJsonFile(file, backup)) changedFiles.push(file);
  const databaseNames: string[] = [...new Set(JSON_COLUMNS.map((target) => target.database))];
  for (const folder of projectFolders(homeFolder)) {
    for (const name of databaseNames) {
      const file: string = path.join(folder, name);
      const rows: number = migrateDatabase(file, backup);
      if (rows > 0) changedFiles.push(file);
      changedRows += rows;
    }
  }
  writeFileSync(path.join(homeFolder, FORMAT_FILE), `${CAMEL_CASE_FORMAT}\n`, "utf-8");
  return { changedFiles, changedRows, backupFolder: backup.folderIfUsed() };
}
