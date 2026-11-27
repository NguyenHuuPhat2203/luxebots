import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { GraphAuth, GraphError, graphGet } from "../src/mail/graph.ts";
import { OSError } from "../src/std/compat.ts";
import { tmpDir } from "./support/helpers.ts";

/** Run `fn` with the global `fetch` replaced. */
async function withFetch(stub: typeof fetch, fn: () => Promise<void>): Promise<void> {
  const real = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    await fn();
  } finally {
    globalThis.fetch = real;
  }
}

test("test_graph_get_says_a_network_error_a_refused_sign_in_and_a_server_error", async () => {
  await withFetch(
    (async () => {
      throw new Error("ECONNRESET");
    }) as unknown as typeof fetch,
    () => assert.rejects(graphGet("https://graph.example/x", "t"), OSError),
  );
  await withFetch((async () => new Response("", { status: 401 })) as unknown as typeof fetch, () =>
    assert.rejects(
      graphGet("https://graph.example/x", "t"),
      new GraphError("Microsoft no longer accepts the sign-in: /inbox login outlook"),
    ),
  );
  await withFetch((async () => new Response("", { status: 500 })) as unknown as typeof fetch, () =>
    assert.rejects(
      graphGet("https://graph.example/x", "t"),
      new GraphError("Microsoft Graph answered HTTP 500"),
    ),
  );
});

test("test_graph_get_sends_the_token_and_reads_the_json", async () => {
  let auth = "";
  await withFetch(
    (async (_url: string, init: RequestInit) => {
      auth = String((init.headers as Record<string, string>).Authorization);
      return new Response(JSON.stringify({ value: [1] }));
    }) as unknown as typeof fetch,
    async () => {
      assert.deepEqual(await graphGet("https://graph.example/x", "tok"), { value: [1] });
    },
  );
  assert.equal(auth, "Bearer tok");
});

test("test_graph_auth_with_nothing_kept_says_to_sign_in", async () => {
  const auth = new GraphAuth(path.join(tmpDir(), "none"), "c", "t");
  await assert.rejects(
    auth.token(),
    new GraphError("not signed in to Microsoft: sign in with /inbox login outlook"),
  );
});

test("test_graph_auth_login_without_a_code_says_why_microsoft_refused", async () => {
  const strays: number[] = [];
  const open = async (url: string) => {
    const q = new URL(url).searchParams;
    const base = `http://127.0.0.1:${new URL(q.get("redirect_uri") as string).port}`;
    // a request that does not carry our state (a favicon) is not the redirect
    strays.push((await fetch(`${base}/favicon.ico`)).status);
    const why = new URLSearchParams({ state: q.get("state") as string, error_description: "no" });
    await fetch(`${base}/?${why}`);
  };
  const auth = new GraphAuth(path.join(tmpDir(), "t"), "c", "t", fetch, open);
  await assert.rejects(auth.login(), new GraphError("not signed in to Microsoft: no"));
  assert.deepEqual(strays, [404]);
});

test("test_graph_auth_login_that_gets_no_answer_in_time_says_so_not_to_sign_in", async () => {
  const auth = new GraphAuth(path.join(tmpDir(), "t"), "c", "t", fetch, async () => {}, 20);
  await assert.rejects(
    auth.login(),
    new GraphError("not signed in to Microsoft: no answer from the browser in time"),
  );
});

test("test_graph_auth_says_a_network_error_at_the_token_endpoint", async () => {
  const http = (async () => {
    throw new Error("ECONNREFUSED");
  }) as unknown as typeof fetch;
  const open = async (url: string) => {
    const q = new URL(url).searchParams;
    const port = new URL(q.get("redirect_uri") as string).port;
    await fetch(`http://127.0.0.1:${port}/?code=x&state=${q.get("state")}`);
  };
  const auth = new GraphAuth(path.join(tmpDir(), "t"), "c", "t", http, open);
  await assert.rejects(auth.login(), OSError);
});

test("test_graph_auth_retired_hands_out_no_token_even_one_it_holds", async () => {
  const http = (async () =>
    new Response(
      JSON.stringify({ access_token: "at", refresh_token: "rt", expires_in: 3600 }),
    )) as unknown as typeof fetch;
  const open = async (url: string) => {
    const q = new URL(url).searchParams;
    const port = new URL(q.get("redirect_uri") as string).port;
    await fetch(`http://127.0.0.1:${port}/?code=x&state=${q.get("state")}`);
  };
  const auth = new GraphAuth(path.join(tmpDir(), "t"), "c", "t", http, open);
  await auth.login();
  assert.equal(await auth.token(), "at");
  auth.retire();
  await assert.rejects(auth.token(), /not signed in to Microsoft/);
});

test("test_graph_auth_says_the_error_of_a_redirect_that_has_no_description", async () => {
  const open = async (url: string) => {
    const q = new URL(url).searchParams;
    const port = new URL(q.get("redirect_uri") as string).port;
    await fetch(`http://127.0.0.1:${port}/?state=${q.get("state")}&error=access_denied`);
  };
  const auth = new GraphAuth(path.join(tmpDir(), "t"), "c", "t", fetch, open);
  await assert.rejects(auth.login(), new GraphError("not signed in to Microsoft: access_denied"));
});
