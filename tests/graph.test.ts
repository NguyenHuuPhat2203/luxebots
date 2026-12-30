import assert from "node:assert/strict";
import { test } from "node:test";
import { GraphAuth, GraphError, graphGet } from "../src/mail/microsoft_graph.ts";
import { OperatingSystemError } from "../src/std/compat.ts";
import { tmpSecrets } from "./support/helpers.ts";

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

test("test_graph_get_sends_the_token_and_says_what_went_wrong", async () => {
  await withFetch(
    (async () => {
      throw new Error("ECONNRESET");
    }) as unknown as typeof fetch,
    () => assert.rejects(graphGet("https://graph.example/x", "t"), OperatingSystemError),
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
  // graph get sends the token and reads the json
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

test("test_graph_auth_with_nothing_kept_or_retired_hands_out_no_token", async () => {
  // graph auth with nothing kept says to sign in
  const auth = new GraphAuth(tmpSecrets(), "c", "t");
  await assert.rejects(
    auth.token(),
    new GraphError("not signed in to Microsoft: sign in with /inbox login outlook"),
  );
  // graph auth retired hands out no token even one it holds
  {
    const http = (async () =>
      new Response(
        JSON.stringify({ access_token: "at", refresh_token: "rt", expires_in: 3600 }),
      )) as unknown as typeof fetch;
    const open = async (url: string) => {
      const q = new URL(url).searchParams;
      const port = new URL(q.get("redirect_uri") as string).port;
      await fetch(`http://127.0.0.1:${port}/?code=x&state=${q.get("state")}`);
    };
    const auth = new GraphAuth(tmpSecrets(), "c", "t", { http, open });
    await auth.login();
    assert.equal(await auth.token(), "at");
    auth.retire();
    await assert.rejects(auth.token(), /not signed in to Microsoft/);
  }
});

test("test_graph_auth_login_says_why_it_ended_without_a_code", async () => {
  // graph auth login without a code says why microsoft refused
  const strays: number[] = [];
  const open = async (url: string) => {
    const q = new URL(url).searchParams;
    const base = `http://127.0.0.1:${new URL(q.get("redirect_uri") as string).port}`;
    // a request that does not carry our state (a favicon) is not the redirect
    strays.push((await fetch(`${base}/favicon.ico`)).status);
    const why = new URLSearchParams({ state: q.get("state") as string, error_description: "no" });
    await fetch(`${base}/?${why}`);
  };
  const auth = new GraphAuth(tmpSecrets(), "c", "t", { http: fetch, open });
  await assert.rejects(auth.login(), new GraphError("not signed in to Microsoft: no"));
  assert.deepEqual(strays, [404]);
  // graph auth login that gets no answer in time says so not to sign in
  {
    const auth = new GraphAuth(tmpSecrets(), "c", "t", {
      http: fetch,
      open: async () => {},
      waitMs: 20,
    });
    await assert.rejects(
      auth.login(),
      new GraphError("not signed in to Microsoft: no answer from the browser in time"),
    );
  }
  // graph auth says a network error at the token endpoint
  {
    const http = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const open = async (url: string) => {
      const q = new URL(url).searchParams;
      const port = new URL(q.get("redirect_uri") as string).port;
      await fetch(`http://127.0.0.1:${port}/?code=x&state=${q.get("state")}`);
    };
    const auth = new GraphAuth(tmpSecrets(), "c", "t", { http, open });
    await assert.rejects(auth.login(), OperatingSystemError);
  }
  // graph auth says the error of a redirect that has no description
  {
    const open = async (url: string) => {
      const q = new URL(url).searchParams;
      const port = new URL(q.get("redirect_uri") as string).port;
      await fetch(`http://127.0.0.1:${port}/?state=${q.get("state")}&error=access_denied`);
    };
    const auth = new GraphAuth(tmpSecrets(), "c", "t", { http: fetch, open });
    await assert.rejects(auth.login(), new GraphError("not signed in to Microsoft: access_denied"));
  }
});
