import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { MAX_SERVERS, McpConfig } from "../src/core/mcp.ts";
import type { Secrets } from "../src/core/secrets.ts";
import { Users } from "../src/core/users.ts";
import type { Project } from "../src/server/project.ts";
import {
  companyApp,
  type PersonalApp,
  personalApp,
  startServer,
  temporaryFolder,
  tmpSecrets,
  WEB_OWNER_CALL,
} from "./support/helpers.ts";

const HEADERS = '{"Authorization": "Bearer HEADERVALUE"}';
const ENV = '{"API_KEY": "ENVVALUE"}';

interface AreaAnswer {
  reply: string;
  status: { servers: { name: string; on: boolean }[]; limit: number };
}

interface McpRig extends Pick<PersonalApp, "app" | "project"> {
  file: string;
  mcp: McpConfig;
  secrets: Secrets;
}

function setup(): McpRig {
  const dir = temporaryFolder();
  const secrets = tmpSecrets();
  const file = path.join(dir, "mcp.json");
  const mcp = new McpConfig(file, secrets);
  const { project, app } = personalApp(dir, new FakeBrain(), { mcp, secrets });
  return { file, mcp, secrets, project, app };
}

async function typed(project: Project, text: string): Promise<string> {
  const lines: string[] = [];
  await project.commands.run(text, {
    ...WEB_OWNER_CALL,
    say: async (said: string): Promise<void> => void lines.push(said),
  });
  return lines.join("\n");
}

const LISTED = { role: "software-engineer", readOnly: false };

test("test_the_mcp_command_round_trips_through_its_file_refuses_a_bad_server_writing_nothing_and_stops_at_a_hundred", async () => {
  {
    const { file, mcp, project } = setup();
    assert.match(await typed(project, "/mcp"), /^no MCP servers \(up to 100\)/);
    assert.match(await typed(project, "/mcp add files npx -y @acme/files /tmp"), /^files added/);
    assert.match(
      await typed(project, "/mcp add wiki --url https://wiki.example.com/mcp"),
      /^wiki added/,
    );
    assert.match(
      await typed(project, "/mcp add feed --url https://feed.example.com/sse --sse"),
      /^feed added/,
    );
    assert.equal(await typed(project, "/mcp off feed"), "feed: off");
    await typed(project, "/mcp roles files software-engineer,ui-engineer");
    await typed(project, "/mcp reads wiki on");

    const saved = JSON.parse(readFileSync(file, "utf-8")).servers;
    assert.deepEqual(saved.files, {
      type: "stdio",
      command: "npx",
      args: ["-y", "@acme/files", "/tmp"],
      on: true,
      roles: ["software-engineer", "ui-engineer"],
      reads: false,
    });
    assert.deepEqual(saved.wiki, {
      type: "http",
      url: "https://wiki.example.com/mcp",
      on: true,
      roles: "all",
      reads: true,
    });
    assert.equal(saved.feed.type, "sse");
    assert.equal(saved.feed.on, false);

    const list = await typed(project, "/mcp");
    assert.match(list, /^MCP servers \(3 of 100;/);
    assert.match(
      list,
      /- files: stdio npx -y @acme\/files \/tmp, on, roles software-engineer, ui-engineer;/,
    );
    assert.match(
      list,
      /- wiki: http https:\/\/wiki\.example\.com\/mcp, on, roles all roles that write \(reads only/,
    );
    assert.match(list, /- feed: sse .*, off,/);
    assert.match(list, /only Claude's agents get these servers/);
    assert.deepEqual(Object.keys(new McpConfig(file, tmpSecrets()).forRun(LISTED)), [
      "files",
      "wiki",
    ]);

    assert.equal(await typed(project, "/mcp drop files"), "files dropped");
    assert.equal(await typed(project, "/mcp drop files"), "no server named files");
    assert.deepEqual(
      mcp.status().servers.map((s) => s.name),
      ["wiki", "feed"],
    );
  }
  {
    const { file, project } = setup();
    const refused = async (line: string, why: RegExp): Promise<void> => {
      assert.match(await typed(project, line), why, line);
    };
    await refused("/mcp add Bad_Name npx x", /\/mcp failed: a name is 1 to 32/);
    await refused("/mcp add has.dot npx x", /a name is 1 to 32/);
    await refused(`/mcp add ${"a".repeat(33)} npx x`, /a name is 1 to 32/);
    await refused("/mcp add luxebots npx x", /harness's own server/);
    await refused("/mcp add ftp --url ftp://x.example.com/mcp", /must start with http/);
    await refused("/mcp add file --url file:///etc/passwd", /must start with http/);
    await refused("/mcp add nourl --url not-a-url", /not a valid url/);
    await refused("/mcp add creds --url https://me:pw@x.example.com/mcp", /user or password/);
    await refused(
      "/mcp add leak --url https://x.example.com/mcp?k=ghp_abcdef123456",
      /holds a token/,
    );
    await refused("/mcp add leak2 npx --token=ghp_abcdef123456", /holds a token/);
    await refused("/mcp add nocommand", /^usage: \/mcp/);
    await refused("/mcp add x --url", /^usage: \/mcp/);
    await refused("/mcp add x --url https://a.example.com --bogus", /^usage: \/mcp/);
    await typed(project, "/mcp add ok npx x");
    await refused("/mcp add ok npx y", /ok exists: drop it first/);
    await refused("/mcp on nothing", /no server named nothing/);
    await refused(
      "/mcp roles ok nobody",
      /unknown role nobody; roles: .*software-engineer.*or all/,
    );
    await refused("/mcp roles ok", /^usage: \/mcp/);
    await refused("/mcp reads ok maybe", /^usage: \/mcp/);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, "utf-8")).servers), ["ok"]);
  }
  {
    const { mcp, project } = setup();
    for (let i = 0; i < MAX_SERVERS; i++)
      mcp.add(`s${i}`, { type: "stdio", command: "x", args: [] });
    assert.match(await typed(project, "/mcp add one-more npx x"), /at most 100 servers/);
    assert.equal(mcp.status().servers.length, MAX_SERVERS);
  }
});

test("test_a_server_is_for_the_roles_it_lists_its_secrets_reach_only_the_run_and_a_broken_file_names_itself", async () => {
  {
    const { mcp } = setup();
    mcp.add("all", { type: "http", url: "https://a.example.com" });
    mcp.add("coders", { type: "stdio", command: "x", args: [] });
    mcp.setRoles("coders", ["software-engineer"]);
    mcp.add("peek", { type: "http", url: "https://b.example.com" });
    mcp.setRoles("peek", ["tech-lead"]);
    mcp.setReads("peek", true);
    mcp.add("off", { type: "http", url: "https://c.example.com" });
    mcp.setOn("off", false);
    const names = (role: string, readOnly: boolean): string[] =>
      Object.keys(mcp.forRun({ role, readOnly })).sort();
    assert.deepEqual(names("software-engineer", false), ["all", "coders"]);
    assert.deepEqual(names("ui-engineer", false), ["all"], "not listed in `coders`");
    assert.deepEqual(names("tech-lead", false), ["all", "peek"]);
    assert.deepEqual(names("tech-lead", true), ["peek"], "`all` does not say it only reads");
    assert.deepEqual(names("software-engineer", true), [], "listed, but it does not read only");
    assert.deepEqual(names("quality-assurance", true), []);
    mcp.setReads("all", true);
    assert.deepEqual(names("quality-assurance", true), ["all"], "reads + roles all: any reader");
  }
  {
    const { file, mcp, secrets, project } = setup();
    await typed(project, "/mcp add wiki --url https://wiki.example.com/mcp");
    await typed(project, "/mcp add files npx x");
    assert.match(await typed(project, "/mcp"), /wiki:.*headers not set \(mcp\.headers:wiki\)/);
    await secrets.put("mcp.headers:wiki", HEADERS);
    await secrets.put("mcp.env:files", ENV);
    const listed = await typed(project, "/mcp");
    assert.match(listed, /headers set \(mcp\.headers:wiki\)/);
    assert.match(listed, /environment set \(mcp\.env:files\)/);

    const run = mcp.forRun(LISTED);
    assert.deepEqual(run.wiki, {
      type: "http",
      url: "https://wiki.example.com/mcp",
      headers: { Authorization: "Bearer HEADERVALUE" },
    });
    assert.deepEqual(run.files, {
      type: "stdio",
      command: "npx",
      args: ["x"],
      env: { API_KEY: "ENVVALUE" },
    });

    const shown = JSON.stringify(mcp.status()) + listed + readFileSync(file, "utf-8");
    assert.ok(!shown.includes("HEADERVALUE") && !shown.includes("ENVVALUE"));

    writeFileSync(
      secrets.file,
      JSON.stringify({ version: 1, secrets: { "mcp.env:files": { value: "SECRETTEXT" } } }),
    );
    assert.throws(
      () => mcp.forRun(LISTED),
      (e) =>
        e instanceof Error &&
        /mcp\.env:files is not a JSON object/.test(e.message) &&
        !e.message.includes("SECRETTEXT"),
    );
  }
  {
    const { mcp, secrets } = setup();
    mcp.add("wiki", { type: "http", url: "https://wiki.example.com/mcp" });
    await secrets.put("mcp.headers:wiki", HEADERS);
    assert.ok(mcp.drop("wiki"));
    assert.equal(secrets.get("mcp.headers:wiki"), null);
    mcp.add("wiki", { type: "http", url: "https://other.example.com/mcp" });
    assert.deepEqual(mcp.forRun(LISTED).wiki, {
      type: "http",
      url: "https://other.example.com/mcp",
    });
  }
  {
    const { file, mcp } = setup();
    writeFileSync(
      file,
      JSON.stringify({
        servers: { good: { type: "http", url: "https://a.example.com" }, bad: { type: "ssh" } },
      }),
    );
    assert.throws(
      () => mcp.status(),
      (e) =>
        e instanceof Error &&
        e.message.startsWith(file) &&
        /server bad: type is not stdio, http or sse/.test(e.message),
    );
    writeFileSync(file, "{not json");
    assert.throws(() => mcp.forRun(LISTED), /mcp\.json/);
  }
});

test("test_the_web_ui_lists_and_changes_servers_through_the_mcp_area_and_a_company_server_has_none", async () => {
  const { app } = setup();
  const server = await startServer(app);
  const users = new Users(path.join(temporaryFolder(), "users.json"));
  const admin = { authorization: `Bearer ${users.add("alice", { admin: true })}` };
  const company = await startServer(companyApp(users).app);
  try {
    const run = async (command: string): Promise<AreaAnswer> =>
      (await (
        await fetch(`${server.url}/api/mcp`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ command }),
        })
      ).json()) as AreaAnswer;
    const added = await run("/mcp add wiki --url https://wiki.example.com/mcp");
    assert.match(added.reply, /^wiki added/);
    assert.deepEqual(
      added.status.servers.map((s) => [s.name, s.on]),
      [["wiki", true]],
    );
    assert.equal((await run("/mcp off wiki")).status.servers[0]?.on, false);
    const read = (await (await fetch(`${server.url}/api/mcp`)).json()) as { limit: number };
    assert.equal(read.limit, MAX_SERVERS);
    const bare = await fetch(`${server.url}/api/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "/mcp" }),
    });
    assert.equal(bare.status, 400);
    assert.equal((await fetch(`${company.url}/api/mcp`, { headers: admin })).status, 404);
  } finally {
    await server.close();
    await company.close();
  }
});

test("test_an_address_in_plain_http_is_taken_only_for_this_machine_and_a_saved_one_is_refused", () => {
  const { file, mcp, secrets } = setup();
  for (const url of ["http://wiki.example.com/mcp", "http://127.0.0.1.example.com/mcp"]) {
    assert.throws(() => mcp.add("remote", { type: "http", url }), /https/, url);
  }
  mcp.add("local", { type: "http", url: "http://localhost:8/mcp" });
  mcp.add("four", { type: "sse", url: "http://127.0.0.1/sse" });
  mcp.add("six", { type: "http", url: "http://[::1]:8/mcp" });

  const saved = JSON.parse(readFileSync(file, "utf-8"));
  saved.servers.old = { type: "http", url: "http://wiki.example.com/mcp" };
  writeFileSync(file, JSON.stringify(saved));
  secrets.set("mcp.headers:old", HEADERS);

  assert.deepEqual(Object.keys(mcp.forRun(LISTED)), ["local", "four", "six"]);
  const old = mcp.status().servers.find((server) => server.name === "old");
  assert.equal(old?.on, false);
  assert.match(old?.target ?? "", /refused: .*https/);
});

test("test_mcp_add_refuses_what_is_shaped_like_a_credential_and_accepts_arguments_that_only_name_one", async () => {
  const { project } = setup();
  const accepted = [
    "/mcp add one npx --auth=oauth --auth-mode=browser",
    "/mcp add two npx --credentials=./creds.json --token-limit=2000000",
    "/mcp add three --url https://mcp.example.com/mcp?auth=oauth",
  ];
  for (const line of accepted) assert.match(await typed(project, line), / added/, line);
  assert.match(
    await typed(project, "/mcp add four npx --db=postgres://user:pass@host"),
    /holds a token/,
  );
});
