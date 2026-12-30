import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Secrets } from "../src/core/secrets.ts";
import { type Migrated, migrateSecrets } from "../src/core/secrets_migration.ts";
import { temporaryFolder } from "./support/helpers.ts";
import { sealedBy, UNSEAL } from "./support/sealer.ts";

type Files = Record<string, string | Buffer>;

function homeWith(files: Files): string {
  const home = temporaryFolder();
  for (const [relative, body] of Object.entries(files)) {
    const file = path.join(home, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
  return home;
}

const base64Sealed = (text: string): string => sealedBy(text).toString("base64");
const json = (value: unknown): string => JSON.stringify(value, null, 1);
const read = (home: string, relative: string): string =>
  readFileSync(path.join(home, relative), "utf-8");
const backups = (home: string): string[] => {
  const dir = path.join(home, "pre-secrets");
  return existsSync(dir) ? readdirSync(dir) : [];
};

interface MigrationRun {
  readonly result: Migrated;
  readonly secrets: Secrets;
  readonly say: string[];
}

async function migrate(home: string, say: string[] = []): Promise<MigrationRun> {
  const secrets = Secrets.inHome(home);
  const result = await migrateSecrets(home, secrets, {
    unseal: UNSEAL,
    report: (line: string): void => void say.push(line),
  });
  return { result, secrets, say };
}

async function moves(
  files: Files,
  values: Record<string, string>,
  after: (home: string) => void,
  changed: string[] = Object.keys(files),
): Promise<string> {
  const home = homeWith(files);
  const before = Object.fromEntries(
    Object.keys(files).map((relative) => [relative, read(home, relative)]),
  );
  const { result, secrets } = await migrate(home);
  assert.deepEqual(result.moved.sort(), Object.keys(values).sort());
  for (const [name, value] of Object.entries(values)) assert.equal(secrets.get(name), value);
  const backup = result.backup;
  assert.ok(backup?.startsWith(path.join(home, "pre-secrets")));
  assert.ok(backup);
  for (const relative of changed) {
    assert.equal(readFileSync(path.join(backup, relative), "utf-8"), before[relative], relative);
  }
  after(home);
  const [folder] = backups(home);
  const again = await migrate(home);
  assert.deepEqual([again.result.moved, again.result.backup], [[], null]);
  assert.deepEqual(backups(home), [folder]);
  assert.deepEqual(
    Object.fromEntries(Object.keys(values).map((name) => [name, again.secrets.get(name)])),
    values,
  );
  return home;
}

test("test_the_old_key_files_and_the_env_file_move_into_the_store_and_leave_the_home", async () => {
  await moves(
    { anthropic_api_key: "sk-ant-old\n" },
    { "anthropic.api_key": "sk-ant-old" },
    (home) => assert.ok(!existsSync(path.join(home, "anthropic_api_key"))),
  );
  await moves(
    { gemini_api_key: base64Sealed("AIza-sealed") },
    { "google.api_key": "AIza-sealed" },
    (home) => assert.ok(!existsSync(path.join(home, "gemini_api_key"))),
  );
  {
    const env = "OTHER=1\nGEMINI_API_KEY=AIza-env\n";
    const home = await moves({ ".env": env }, { "google.api_key": "AIza-env" }, (migrated) =>
      assert.ok(!existsSync(path.join(migrated, ".env"))),
    );
    const [folder] = backups(home);
    assert.equal(read(home, `pre-secrets/${folder}/.env`), env);
  }
  {
    const home = homeWith({
      gemini_api_key: base64Sealed("AIza-sealed"),
      ".env": "GEMINI_API_KEY=AIza-env\n",
    });
    const { secrets } = await migrate(home);
    assert.equal(secrets.get("google.api_key"), "AIza-sealed");
    assert.ok(
      !existsSync(path.join(home, ".env")) && !existsSync(path.join(home, "gemini_api_key")),
    );
  }
  {
    const home = homeWith({ ".env": "OTHER=1\n" });
    const { result } = await migrate(home);
    assert.deepEqual([result.moved, result.backup], [[], null]);
    assert.equal(read(home, ".env"), "OTHER=1\n");
  }
  {
    const home = homeWith({ anthropic_api_key: "sk-ant-old" });
    Secrets.inHome(home).set("anthropic.api_key", "sk-ant-newer");
    const { result, secrets } = await migrate(home);
    assert.deepEqual(result.moved, []);
    assert.equal(secrets.get("anthropic.api_key"), "sk-ant-newer");
    assert.ok(!existsSync(path.join(home, "anthropic_api_key")));
    assert.equal(
      readFileSync(path.join(result.backup as string, "anthropic_api_key"), "utf-8"),
      "sk-ant-old",
    );
  }
});

test("test_the_stores_old_names_move_to_the_new_ones_with_a_backup_a_kept_new_value_wins_and_a_start_with_nothing_old_changes_nothing", async () => {
  {
    const store = {
      version: 1,
      secrets: {
        "gemini.api_key": {
          value: "AIza-old",
          updated_at: "2026-01-01",
          verifiedAt: "2026-01-02",
        },
        "google.client_secret": {
          value: "GOCSPX-old",
          updated_at: "2026-01-01",
          verifiedAt: null,
        },
        "gmail.client_secret": { value: "GOCSPX-new", updated_at: "2026-02-01", verifiedAt: null },
      },
    };
    const home = homeWith({ "secrets.json": json(store) });
    const before = read(home, "secrets.json");
    const { result, secrets } = await migrate(home);
    assert.deepEqual(result.renamed.sort(), ["gemini.api_key", "google.client_secret"]);
    assert.equal(secrets.get("google.api_key"), "AIza-old");
    assert.equal(
      secrets.list().find((listed) => listed.name === "google.api_key")?.verifiedAt,
      "2026-01-02",
    );
    assert.equal(secrets.get("gmail.client_secret"), "GOCSPX-new");
    assert.equal(secrets.get("gemini.api_key"), null);
    assert.equal(secrets.get("google.client_secret"), null);
    assert.ok(result.backup);
    assert.equal(readFileSync(path.join(result.backup, "secrets.json"), "utf-8"), before);
    const again = await migrate(home);
    assert.deepEqual([again.result.renamed, again.result.backup], [[], null]);
  }
  {
    const home = homeWith({ "settings.json": "{}" });
    const { result } = await migrate(home);
    assert.deepEqual([result.moved, result.unreadable, result.backup], [[], [], null]);
    assert.ok(!existsSync(path.join(home, "secrets.json")) && backups(home).length === 0);
  }
});

test("test_the_tokens_of_the_json_files_and_the_sealed_sign_in_caches_move_and_the_files_keep_the_rest", async () => {
  {
    const git = {
      on: true,
      pollIntervalS: 60,
      hosts: {
        gitlab: {
          url: "https://gitlab.example",
          sealed: base64Sealed("glpat-sealed"),
          user: "ann",
          error: "",
        },
        github: { url: "https://github.com", token: "ghp_plain", user: "bob", error: "" },
      },
    };
    await moves(
      { "git.json": json(git) },
      { "gitlab.token": "glpat-sealed", "github.token": "ghp_plain" },
      (home) => {
        const now = JSON.parse(read(home, "git.json"));
        assert.deepEqual(now.hosts.gitlab, {
          url: "https://gitlab.example",
          user: "ann",
          error: "",
        });
        assert.deepEqual(now.hosts.github, { url: "https://github.com", user: "bob", error: "" });
        assert.deepEqual([now.on, now.pollIntervalS], [true, 60]);
        assert.ok(!read(home, "git.json").includes("glpat"));
      },
    );
  }
  {
    const bot = (token: string): object => ({
      token,
      name: "crew",
      on: true,
      allow: [1],
      owner: 1,
      names: {},
      requests: [],
    });
    await moves(
      {
        "telegram.json": json(bot("123:tg")),
        "discord.json": json(bot("dc-token")),
        "slack.json": json(bot("xapp-1-aaa xoxb-2-bbb")),
      },
      {
        "telegram.token": "123:tg",
        "discord.token": "dc-token",
        "slack.app_token": "xapp-1-aaa",
        "slack.bot_token": "xoxb-2-bbb",
      },
      (home) => {
        for (const app of ["telegram", "discord", "slack"]) {
          const now = JSON.parse(read(home, `${app}.json`));
          assert.ok(!("token" in now), app);
          assert.deepEqual([now.name, now.allow, now.owner], ["crew", [1], 1]);
        }
      },
    );
  }
  {
    const inbox = {
      mailboxes: {
        outlook: { client_id: "o-id", tenant_id: "t", owner: "me@corp" },
        gmail: { client_id: "g-id", tenant_id: "", client_secret: "GOCSPX-sec", owner: "me@gmail" },
      },
      on: true,
      keepDays: 7,
      mcp: { type: "http", url: "https://mcp.example/x", headers: { Authorization: "Bearer m" } },
      slack: "https://hooks.slack.com/services/T/B/H",
    };
    await moves(
      { "inbox.json": json(inbox) },
      {
        "gmail.client_secret": "GOCSPX-sec",
        "inbox.slack_webhook": "https://hooks.slack.com/services/T/B/H",
        "inbox.mcp_headers": JSON.stringify({ Authorization: "Bearer m" }),
      },
      (home) => {
        const now = JSON.parse(read(home, "inbox.json"));
        assert.equal(now.mailboxes.gmail.client_id, "g-id");
        assert.ok(!("client_secret" in now.mailboxes.gmail) && !("slack" in now));
        assert.deepEqual(now.mcp, { type: "http", url: "https://mcp.example/x" });
        assert.deepEqual([now.keepDays, now.mailboxes.outlook.owner], [7, "me@corp"]);
      },
    );
  }
  {
    const cache = (who: string): string =>
      JSON.stringify({
        access_token: "a",
        refresh_token: `r-${who}`,
        expires_at: 1,
        username: who,
      });
    await moves(
      { "outlook.token": sealedBy(cache("o")), "gmail.token": sealedBy(cache("g")) },
      { "outlook.oauth": cache("o"), "gmail.oauth": cache("g") },
      (home) =>
        assert.ok(
          !existsSync(path.join(home, "outlook.token")) &&
            !existsSync(path.join(home, "gmail.token")),
        ),
    );
  }
  {
    const cache = JSON.stringify({
      access_token: "a",
      refresh_token: "r-old",
      expires_at: 1,
      username: "o",
    });
    await moves(
      {
        "inbox.token": sealedBy(cache),
        "inbox.json": json({ source: "graph", client_id: "c", tenant_id: "t" }),
      },
      { "outlook.oauth": cache },
      (home) => assert.ok(!existsSync(path.join(home, "inbox.token"))),
      ["inbox.token"],
    );
  }
  {
    const hook = "https://hooks.slack.com/services/R/R/R";
    await moves(
      {
        "projects/proj-a/routines.json": json([
          { id: "ab12", when: "daily 08:00", prompt: "x", slack: hook },
          { id: "cd34", when: "daily 09:00", prompt: "y", slack: "" },
        ]),
      },
      { "routines.slack_webhook:proj-a:ab12": hook },
      (home) => {
        const now = JSON.parse(read(home, "projects/proj-a/routines.json"));
        assert.deepEqual(
          now.map((routine: { id: string }) => routine.id),
          ["ab12", "cd34"],
        );
        assert.ok(now.every((routine: object) => !("slack" in routine)));
      },
    );
  }
});

test("test_a_sealed_value_that_cannot_be_read_is_reported_once_marked_and_its_file_left", async () => {
  {
    const git = {
      on: true,
      pollIntervalS: 30,
      hosts: {
        gitlab: {
          url: "https://gitlab.com",
          sealed: base64Sealed("glpat-x"),
          user: "ann",
          error: "",
        },
      },
    };
    const home = homeWith({ "git.json": json(git), gemini_api_key: base64Sealed("AIza-x") });
    const say: string[] = [];
    const secrets = Secrets.inHome(home);
    const foreign = async (): Promise<never> =>
      Promise.reject(new Error("sealed for another user"));
    const first = await migrateSecrets(home, secrets, {
      unseal: foreign,
      report: (line: string): void => void say.push(line),
    });
    assert.deepEqual(first.unreadable.sort(), ["gitlab.token", "google.api_key"]);
    assert.equal(say.length, 2);
    assert.ok(
      say.every(
        (line) => line.startsWith("secrets: ") && !line.includes("glpat") && !line.includes("AIza"),
      ),
    );
    assert.equal(first.backup, null);
    assert.equal(read(home, "git.json"), json(git));
    assert.ok(existsSync(path.join(home, "gemini_api_key")));
    assert.ok(secrets.needsReset("gitlab.token") && secrets.needsReset("google.api_key"));

    const again = await migrateSecrets(home, Secrets.inHome(home), {
      unseal: foreign,
      report: (line: string): void => void say.push(line),
    });
    assert.deepEqual(again.unreadable, []);
    assert.equal(say.length, 2);
  }
});

test("test_a_file_that_cannot_be_read_or_holds_no_credential_is_said_or_left_alone_and_the_mcp_environment_moves", async () => {
  const say: string[] = [];
  const files = {
    "telegram.json": "{ broken",
    "inbox.json": "[1]",
    "projects/p/routines.json": "{ nope",
    "git.json": json({ hosts: 5 }),
    "slack.json": json({ token: "no tokens in here", name: "x" }),
    "discord.json": json({ name: "d" }),
    "projects/q/routines.json": json({ not: "a list" }),
    "projects/r/routines.json": json([
      { id: "a1", when: "daily 08:00", prompt: "x", slack: "" },
      { id: "a2", when: "daily 09:00", prompt: "y" },
      null,
      { slack: "https://hooks.slack.com/services/N/O/ID" },
    ]),
  };
  const home = homeWith(files);
  const { result } = await migrate(home, say);
  assert.deepEqual([result.moved, result.unreadable, result.backup], [[], [], null]);
  for (const [relative, body] of Object.entries(files)) {
    assert.equal(read(home, relative), body, relative);
  }
  const named = say.map((line) => /secrets: (.*) could not be read/.exec(line)?.[1] ?? "");
  assert.deepEqual(named.map((file) => path.basename(file)).sort(), [
    "inbox.json",
    "routines.json",
    "telegram.json",
  ]);
  assert.ok(say.every((line) => line.endsWith("its credentials are left where they are")));

  const env = { API_KEY: "env-value", OTHER: "ünï" };
  await moves(
    {
      "inbox.json": json({
        mailboxes: {},
        mcp: { type: "stdio", command: "x", args: [], env },
      }),
    },
    { "inbox.mcp_env": JSON.stringify(env) },
    (migrated) => {
      const now = JSON.parse(read(migrated, "inbox.json"));
      assert.deepEqual(now.mcp, { type: "stdio", command: "x", args: [] });
    },
  );
});
