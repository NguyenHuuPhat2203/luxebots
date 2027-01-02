import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { Secrets } from "../src/core/secrets.ts";
import { Users } from "../src/core/users.ts";
import type { ChannelMessage } from "../src/core/wire.ts";
import { exportLog } from "../src/server/export.ts";
import { Redactor } from "../src/std/redact.ts";
import {
  companyApp,
  FakeAuth,
  personalApp,
  startServer,
  temporaryFolder,
  WEB_OWNER_CALL,
} from "./support/helpers.ts";

const CHAT = "web:ab12cd34";
const TOKEN = `ghp_${"A1".repeat(18)}`;
const NOW = new Date(2026, 11, 5, 10, 30);
const REPO: string = String.raw`C:\Users\phat\proj`;

const trace = (
  kind: Extract<ChannelMessage, { type: "trace" }>["kind"],
  text: string,
  more: Record<string, unknown> = {},
): ChannelMessage =>
  ({ type: "trace", channel: CHAT, role: "developer", kind, text, ...more }) as ChannelMessage;

const outputLines = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n");

const LOG: ChannelMessage[] = [
  {
    type: "human",
    channel: CHAT,
    text: "Mail jane@corp.io, call +84 912 345 678",
    at: Math.floor(NOW.getTime() / 1000),
  },
  trace("text", "Sure.\n```ts\nconst a = 1;\n```\nDone <script>alert(1)</script>"),
  trace("text", "I will think about jane@corp.io", { input: { thinking: true } }),
  trace("tool_use", `curl -H "Authorization: Bearer ${"k9".repeat(10)}" x`, {
    tool: "Bash",
    call: "c1",
  }),
  trace(
    "tool_result",
    `ok jane@corp.io\n\`\`\`\n</details><script>alert(2)</script>\n${outputLines}`,
    {
      call: "c1",
      input: { isError: false },
    },
  ),
  trace("diff", "@@ -1 +1 @@\n-old\n+new password=hunter2", {
    input: { file: String.raw`C:\Users\phat\a.ts`, add: 1, del: 1 },
  }),
  {
    type: "ask",
    kind: "change",
    key: "change",
    channel: CHAT,
    gate: null,
    text: "Keep it? </details>",
    taskId: null,
  },
  {
    type: "decision",
    kind: "change",
    key: "change",
    channel: CHAT,
    gate: null,
    taskId: null,
    approved: true,
  },
  { type: "notify", channel: CHAT, text: "Note for bob@corp.io" },
  trace("task", "sub", { input: { model: "sonnet", status: "running" } }),
  trace("result", "", { input: { costUsd: 0.5 } }),
  trace("result", "", { role: "router", input: { costUsd: 9 } }),
  { type: "human", channel: CHAT, text: "second: JANE@corp.io again", told: true },
];

const redacted = (): ReturnType<typeof exportLog> =>
  exportLog(LOG, { format: "md", channel: CHAT, repo: REPO, now: NOW, redactor: new Redactor() });

function counted(markdown: string): Record<string, number> {
  const line = /^- Redacted: (.*)$/m.exec(markdown)?.[1] ?? "";
  return Object.fromEntries(
    line
      .split(" ")
      .map((p) => p.split("="))
      .map(([k, n]) => [k, Number(n)]),
  );
}

test("test_a_markdown_or_raw_export_has_its_header_lines_names_and_nothing_secret", () => {
  const { name, type, body } = redacted();
  assert.equal(
    name,
    "luxebots-Mail-email-1-call-phone-1-2026-12-05.md",
    "a markdown export has its header the lines in order and nothing secret",
  );
  assert.match(type, /^text\/markdown/);
  const lines = body.split("\n");
  assert.equal(lines[0], "# Mail [email-1], call [phone-1]");
  assert.ok(body.includes("- Project: `~\\proj`"), "the home folder is a tilde");
  assert.ok(body.includes("- Exported: 2026-12-05 10:30"));
  assert.ok(body.includes("- Roles: developer, router"));
  assert.ok(body.includes("- Models: sonnet"));
  assert.ok(body.includes("- Cost: $0.50"), "the router's cost is not the chat's");
  assert.deepEqual(counted(body), { email: 5, phone: 2, path: 2, credential: 2 });
  assert.ok(body.includes("is no guarantee"));
  const positionOf = (fragment: string): number => {
    const i = body.indexOf(fragment);
    assert.ok(i >= 0, fragment);
    return i;
  };
  const order = [
    "### You (2026-12-05 10:30)",
    "### developer",
    "**Bash**",
    "**~\\a.ts** (+1 -1)",
    "### Slip (change)",
    "**Answer:** change slip approved",
    "> Note for [email-2]",
    "### You (steered)",
  ].map(positionOf);
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
    "the blocks follow the order of the log",
  );
  assert.ok(body.includes("```ts\nconst a = 1;\n```"), "a reply keeps its markdown");
  assert.ok(body.includes('**Bash** `curl -H "Authorization: Bearer [credential-1]" x`'));
  assert.ok(body.includes("```diff\n@@ -1 +1 @@\n-old\n+new password=[credential-2]\n```"));
  assert.ok(!body.includes("I will think"), "the model's thinking is left out");
  assert.ok(body.includes("… 103 lines, the rest is left out"), "an output is clipped");
  assert.ok(!body.includes("line 99"));
  assert.ok(
    body.includes("\n````text\nok [email-1]\n```\n"),
    "a fence longer than the ticks inside",
  );
  for (const secret of ["jane", "JANE", "hunter2", "phat", "+84", "k9k9", "bob@"]) {
    assert.ok(!body.includes(secret), `${secret} is not in the file`);
  }
  function theSameValueIsTheSamePlaceholderInEveryLineOfTheExport(): void {
    const { body } = redacted();
    assert.equal(
      body.match(/\[email-1\]/g)?.length,
      4,
      "the title, the first message, an output and the last message: one address, written three ways",
    );
    assert.equal(body.match(/\[email-2\]/g)?.length, 1, "bob's, in a note");
    assert.equal(body.match(/\[phone-1\]/g)?.length, 2);
  }
  theSameValueIsTheSamePlaceholderInEveryLineOfTheExport();
  function aRawExportKeepsEverythingAndSaysSo(): void {
    const { name, body } = exportLog(LOG, {
      format: "md",
      channel: CHAT,
      repo: REPO,
      now: NOW,
      redactor: null,
    });
    assert.ok(body.includes("jane@corp.io"));
    assert.ok(body.includes("password=hunter2"));
    assert.ok(body.includes("- Redacted: off"));
    assert.ok(body.includes("is not redacted"));
    assert.ok(body.includes(String.raw`C:\Users\phat\proj`));
    assert.equal(name, "luxebots-Mail-jane-corp-io-call-84-912-345-678-2026-12-05.md");
  }
  aRawExportKeepsEverythingAndSaysSo();
  const only = (text: string, channel = CHAT): string =>
    exportLog([{ type: "human", channel, text }], {
      format: "md",
      channel,
      repo: "r",
      now: NOW,
      redactor: new Redactor(),
    }).name;
  assert.equal(
    only("Chào bạn, đây là Đức"),
    "luxebots-Chao-ban-day-la-Duc-2026-12-05.md",
    "the file name comes from the redacted title and falls back to the channel",
  );
  assert.equal(only("a".repeat(100)).length, "luxebots-".length + 40 + "-2026-12-05.md".length);
  assert.equal(only("???"), "luxebots-chat-2026-12-05.md");
  const none = exportLog([{ type: "notify", channel: "ab12cd34", text: "x" }], {
    format: "html",
    channel: "ab12cd34",
    repo: "r",
    now: NOW,
    redactor: null,
  });
  assert.equal(none.name, "luxebots-ab12cd34-2026-12-05.html");
});

test("test_an_html_export_is_safe_and_fences_and_backticks_cannot_break_it", () => {
  const { name, type, body } = exportLog(LOG, {
    format: "html",
    channel: CHAT,
    repo: REPO,
    now: NOW,
    redactor: new Redactor(),
  });
  assert.equal(
    name,
    "luxebots-Mail-email-1-call-phone-1-2026-12-05.html",
    "an html export is one page with no script no address to load and every string escaped",
  );
  assert.match(type, /^text\/html/);
  assert.ok(body.startsWith("<!doctype html>\n"));
  assert.ok(body.includes("<title>Mail [email-1], call [phone-1]</title>"));
  assert.ok(body.includes("prefers-color-scheme:dark"));
  assert.ok(!/<script/i.test(body), "no script, written or injected");
  for (const loads of [
    /\bsrc\s*=/i,
    /\bhref\s*=/i,
    /<link/i,
    /<img/i,
    /<iframe/i,
    /url\(/i,
    /@import/i,
    /\son\w+\s*=/i,
  ]) {
    assert.ok(!loads.test(body), String(loads));
  }
  assert.ok(body.includes("Done &lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(body.includes("&lt;/details&gt;&lt;script&gt;alert(2)&lt;/script&gt;"));
  assert.ok(body.includes("Keep it? &lt;/details&gt;"));
  assert.equal(
    body.match(/<details/g)?.length,
    body.match(/<\/details>/g)?.length,
    "the transcript opens and closes no element of its own: one `details` per tool output",
  );
  assert.equal(body.match(/<details/g)?.length, 1);
  assert.ok(body.includes("<summary>output (31 lines)</summary>"));
  assert.ok(body.includes('<pre class="diff">'));
  assert.ok(body.includes('<span class="add">+new password=[credential-2]</span>'));
  assert.ok(body.includes("<pre>const a = 1;</pre>"), "a fenced block of a reply is a pre");
  for (const secret of ["jane", "hunter2", "phat", "+84"]) {
    assert.ok(!body.includes(secret), `${secret} is not in the page`);
  }
  function anUnclosedFenceInAReplyDoesNotSwallowThePageAndARoleCannotInject(): void {
    const messages: ChannelMessage[] = [
      trace("text", "start\n```\nnever closed </pre><b>x</b>", {
        role: "<img src=x onerror=alert(1)>",
      }),
      trace("tool_use", "</code><script>x()</script>", { tool: "<b>Tool</b>" }),
    ];
    const { body } = exportLog(messages, {
      format: "html",
      channel: CHAT,
      repo: "r",
      now: NOW,
      redactor: null,
    });
    assert.ok(!/<script|<img/i.test(body));
    assert.ok(!body.includes("<b>Tool</b>") && body.includes("&lt;b&gt;Tool&lt;/b&gt;"));
    assert.ok(body.includes("&lt;img src=x onerror=alert(1)&gt;"));
    assert.ok(body.includes("<pre>never closed &lt;/pre&gt;&lt;b&gt;x&lt;/b&gt;</pre>"));
    assert.equal(body.match(/<pre/g)?.length, body.match(/<\/pre>/g)?.length);
  }
  anUnclosedFenceInAReplyDoesNotSwallowThePageAndARoleCannotInject();
  function backticksInAToolSummaryAndAnOutputCannotBreakTheMarkdown(): void {
    const messages: ChannelMessage[] = [
      trace("tool_use", "echo `date`", { tool: "Bash", call: "c" }),
      trace("tool_result", "a\n`````\nb", { call: "c" }),
    ];
    const { body } = exportLog(messages, {
      format: "md",
      channel: CHAT,
      repo: "r",
      now: NOW,
      redactor: null,
    });
    assert.ok(body.includes("**Bash** `` echo `date` ``"));
    assert.ok(body.includes("``````text\na\n`````\nb\n``````"), "six ticks around five");
  }
  backticksInAToolSummaryAndAnOutputCannotBreakTheMarkdown();
  {
    const sentAt = Math.floor(NOW.getTime() / 1000);
    const messages: ChannelMessage[] = [
      trace("rate_limit", "slow down"),
      {
        type: "ask",
        kind: "change",
        key: "k",
        channel: CHAT,
        gate: null,
        text: "ok?",
        taskId: null,
      },
      {
        type: "decision",
        kind: "change",
        key: "k",
        channel: CHAT,
        gate: null,
        taskId: null,
        approved: false,
      },
      {
        type: "decision",
        kind: "change",
        key: "k",
        channel: CHAT,
        gate: null,
        taskId: null,
        approved: true,
        withdrawn: true,
      },
      {
        type: "decision",
        kind: "change",
        key: "k",
        channel: CHAT,
        gate: null,
        taskId: null,
        approved: true,
      },
      { type: "notify", channel: CHAT, text: "timed", at: sentAt },
      {
        type: "human",
        channel: CHAT,
        text: "look",
        seat: "guest",
        images: 2,
        pdfs: ["a.pdf"],
        at: sentAt,
      },
      trace("tool_result", "orphan out", { tool: "Read" }),
      trace("tool_result", "", { call: "gone", input: { isError: true } }),
      trace("text", "   "),
      trace("text", "sub reply", { parent: "p1" }),
    ];
    const options = { channel: CHAT, repo: "/r", now: NOW, redactor: null };
    const markdown = exportLog(messages, { ...options, format: "md" }).body;
    for (const want of [
      "# look\n",
      "### Slip (change)\n\nok?",
      "**Answer:** change slip rejected",
      "**Answer:** change slip approved",
      "**Answer:** change slip withdrawn",
      "> 2026-12-05 10:30 timed",
      "### You (2026-12-05 10:30, guest, 2 image(s), a.pdf)\n\nlook",
      "**Read** ``\n\n```text\norphan out\n```",
      "**tool** ``\n\n_no output_",
      "### developer (subagent)\n\nsub reply",
    ]) {
      assert.ok(markdown.includes(want), want);
    }
    assert.ok(!markdown.includes("slow down"), "a rate limit is not part of the chat");
    assert.equal(markdown.match(/### developer/g)?.length, 1, "a blank reply is not a block");
    const page = exportLog(messages, { ...options, format: "html" }).body;
    for (const want of [
      '<section class="slip"><h3>Slip <small>change</small></h3>',
      '<p class="note"><small>2026-12-05 10:30</small> timed</p>',
      "<small>2026-12-05 10:30, guest, 2 image(s), a.pdf</small>",
      '<p class="tool"><b>Read</b> <code></code></p><details><summary>output (1 lines)</summary>',
      '<details class="error"><summary>error output (0 lines)</summary>',
      '<section class="reply"><h3>developer <small>subagent</small></h3>',
    ]) {
      assert.ok(page.includes(want), want);
    }
  }
});

type Served = ReturnType<typeof personalApp> & {
  server: Awaited<ReturnType<typeof startServer>>;
};

async function served(lines: string[]): Promise<Served> {
  const dir = temporaryFolder();
  const secrets = Secrets.inHome(dir);
  secrets.set("github.token", TOKEN);
  const auth = new (class extends FakeAuth {
    override async status(): Promise<{ loggedIn: boolean; name: string }> {
      return { loggedIn: true, name: "Zed Quill" };
    }
  })();
  const built = personalApp(dir, new FakeBrain(), { secrets, auth });
  for (const text of lines) built.project.log.append(CHAT, { type: "human", channel: CHAT, text });
  const server = await startServer(built.app);
  return { ...built, server };
}

const get = (url: string, route: string, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(`${url}/api/export?${route}`, { headers });

test("test_the_export_route_downloads_the_chat_redacted_and_refuses_what_it_cannot_serve", async () => {
  const app = await served([
    "hi zed quill, jane@corp.io",
    `token ${TOKEN}`,
    `again ${encodeURIComponent(TOKEN)} 8.8.8.8`,
  ]);
  try {
    const response = await get(
      app.server.url,
      `channel=${encodeURIComponent(CHAT)}&format=md&raw=0`,
    );
    assert.equal(
      response.status,
      200,
      "the export route downloads the chat redacted with the stores secrets and the account taken out",
    );
    assert.match(response.headers.get("content-type") ?? "", /^text\/markdown/);
    assert.match(
      response.headers.get("content-disposition") ?? "",
      /^attachment; filename="luxebots-hi-name-1-email-1-\d{4}-\d{2}-\d{2}\.md"$/,
    );
    const body = await response.text();
    assert.ok(body.includes("hi [name-1], [email-1]"));
    assert.ok(body.includes("token [secret:github.token]"));
    assert.ok(body.includes("again [secret:github.token] [ip-1]"));
    assert.ok(!body.includes(TOKEN));
    const html = await get(app.server.url, `channel=${encodeURIComponent(CHAT)}&format=html`);
    assert.match(html.headers.get("content-security-policy") ?? "", /default-src 'none'/);
    assert.match(await html.text(), /^<!doctype html>/);
  } finally {
    await app.server.close();
  }
  async function theExportRouteRefusesWhatItCannotServeAndRawKeepsTheOwnersData(): Promise<void> {
    const app = await served([`mail jane@corp.io`]);
    try {
      const ask = (query: string): Promise<Response> => get(app.server.url, query);
      assert.equal((await ask(`channel=${encodeURIComponent(CHAT)}&format=pdf`)).status, 400);
      assert.equal((await ask(`channel=${encodeURIComponent(CHAT)}&raw=yes`)).status, 400);
      assert.equal((await ask(`channel=web%3Aunknown`)).status, 404);
      const raw = await ask(`channel=${encodeURIComponent(CHAT)}&raw=1`);
      assert.equal(raw.status, 200);
      assert.ok((await raw.text()).includes("jane@corp.io"));
    } finally {
      await app.server.close();
    }
  }
  await theExportRouteRefusesWhatItCannotServeAndRawKeepsTheOwnersData();
});

test("test_a_company_server_and_the_export_command_keep_raw_to_the_admin", async () => {
  const users = new Users(path.join(temporaryFolder(), "users.json"));
  const alice = users.add("alice", { admin: true });
  const bob = users.add("bob");
  const built = companyApp(users);
  built.projects
    .projectOf("alice", null)
    .log.append(CHAT, { type: "human", channel: CHAT, text: "a@corp.io" });
  built.projects
    .projectOf("bob", null)
    .log.append("web:bb", { type: "human", channel: "web:bb", text: "b@corp.io" });
  const server = await startServer(built.app);
  try {
    const requestAs = (key: string, query: string): Promise<Response> =>
      get(server.url, query, { authorization: `Bearer ${key}` });
    assert.equal(
      (await get(server.url, `channel=${CHAT}`)).status,
      401,
      "on a company server raw is the admins and each user exports only their own chats",
    );
    const raw = await requestAs(alice, `channel=${encodeURIComponent(CHAT)}&raw=1`);
    assert.equal(raw.status, 200);
    assert.ok((await raw.text()).includes("a@corp.io"));
    const refused = await requestAs(bob, "channel=web%3Abb&raw=1");
    assert.equal(refused.status, 403);
    assert.ok(!(await refused.text()).includes("b@corp.io"));
    const own = await requestAs(bob, "channel=web%3Abb");
    assert.equal(own.status, 200);
    assert.ok((await own.text()).includes("[email-1]"));
    assert.equal(
      (await requestAs(bob, `channel=${encodeURIComponent(CHAT)}`)).status,
      404,
      "alice's chat",
    );
  } finally {
    await server.close();
  }
  const app = await served([]);
  try {
    const said: string[] = [];
    const run = (
      text: string,
      call: Partial<typeof WEB_OWNER_CALL> & { origin?: string } = {},
    ): Promise<unknown> =>
      app.project.commands.run(text, {
        ...WEB_OWNER_CALL,
        chat: CHAT,
        origin: "http://127.0.0.1:1",
        ...call,
        say: async (reply: string): Promise<void> => void said.push(reply),
      });
    await run("/export");
    assert.match(
      said.pop() ?? "",
      /redacted .* no guarantee.*: http:\/\/127\.0\.0\.1:1\/api\/export\?channel=web%3Aab12cd34&format=md&raw=0$/,
      "the export command answers with a link and keeps raw for the admin and the web",
    );
    await run("/export html");
    assert.ok((said.pop() ?? "").endsWith("&format=html&raw=0"));
    await run("/export --raw md");
    assert.match(said.pop() ?? "", /for you alone: .*&format=md&raw=1$/);
    await run("/export --raw", { admin: false });
    assert.equal(said.pop(), "/export --raw is for this server's admin");
    await run("/export pdf");
    assert.equal(said.pop(), "usage: /export [md|html] [--raw]");
    await run("/export", { via: "editor" });
    assert.equal(said.pop(), "/export: type it in the web UI");
    await run("/export", { origin: undefined });
    assert.ok((said.pop() ?? "").includes(": /api/export?channel="));
  } finally {
    await app.server.close();
  }
});
