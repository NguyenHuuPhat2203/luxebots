import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { Users } from "../src/core/users.ts";
import { EditorEndpoint } from "../src/server/editor/endpoint.ts";
import { Req } from "../src/server/http.ts";
import { companyApp, freshHome, startServer, temporaryFolder } from "./support/helpers.ts";

const TRIES = 200_000;

function collidingOpenings(repoA: string, repoB: string): [string, string] {
  const chatOf = (repo: string, opening: string): string =>
    createHash("sha1").update(`${repo}\n${opening}`).digest("hex").slice(0, 8);
  const seen = new Map<string, string>();
  for (let count = 0; count < TRIES; count += 1) {
    seen.set(chatOf(repoA, `alpha ${count}`), `alpha ${count}`);
  }
  for (let count = 0; count < TRIES * 4; count += 1) {
    const found = seen.get(chatOf(repoB, `beta ${count}`));
    if (found !== undefined) return [found, `beta ${count}`];
  }
  return assert.fail("no collision");
}

test("test_two_users_whose_chats_have_the_same_id_keep_their_own_editor_tools", async () => {
  freshHome();
  const users = new Users(path.join(temporaryFolder(), "users.json"));
  const { projects } = companyApp(users, new FakeBrain());
  const endpoint = new EditorEndpoint(
    { projects, nothing: null, loggedIn: async () => true },
    { tools: "mcp" },
  );
  const server = await startServer({
    handler: async (raw: IncomingMessage, response: ServerResponse): Promise<void> => {
      const request = new Req(raw);
      request.user = { name: request.header("x-user"), admin: false };
      await endpoint.completions(request, response);
    },
  });
  const [ann, bob] = [projects.shownTo("ann"), projects.shownTo("bob")];
  const [annSays, bobSays] = collidingOpenings(ann.repo, bob.repo);
  const chat = `vscode:${createHash("sha1").update(`${ann.repo}\n${annSays}`).digest("hex").slice(0, 8)}`;
  const send = async (user: string, content: string, tool: string): Promise<void> => {
    const reply = await fetch(server.url, {
      method: "POST",
      headers: { "x-user": user },
      body: JSON.stringify({
        model: "luxebots",
        stream: false,
        messages: [{ role: "user", content }],
        tools: [{ type: "function", function: { name: tool, parameters: { type: "object" } } }],
      }),
    });
    assert.equal(reply.status, 200, await reply.text());
  };
  const lentTo = (project: typeof ann | undefined): string[] =>
    endpoint.toolkitOf(chat, project)?.functions.map((lent) => lent.name) ?? [];
  try {
    await send("ann", annSays, "read_file");
    await send("bob", bobSays, "run_in_terminal");
    assert.deepEqual(lentTo(ann), ["read_file"]);
    assert.deepEqual(lentTo(bob), ["run_in_terminal"]);
    ann.links.touch(chat, "F1", { editor: true });
    assert.deepEqual(lentTo(undefined), ["read_file"], "the one project with a feature there");
    bob.links.touch(chat, "F2", { editor: true });
    assert.deepEqual(lentTo(undefined), [], "nobody's tools when it cannot be told");
  } finally {
    await server.close();
  }
});
