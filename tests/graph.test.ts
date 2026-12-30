import assert from "node:assert/strict";
import { test } from "node:test";
import { GraphAuth, GraphError, graphGet } from "../src/mail/microsoft_graph.ts";
import { SystemFailureError } from "../src/std/errors.ts";
import { tmpSecrets } from "./support/helpers.ts";

async function withFetch(stub: typeof fetch, run: () => Promise<void>): Promise<void> {
  const real = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    await run();
  } finally {
    globalThis.fetch = real;
  }
}

test("test_graph_get_sends_the_token_and_says_what_went_wrong", async () => {
  await withFetch(
    (async () => {
      throw new Error("ECONNRESET");
    }) as unknown as typeof fetch,
    () => assert.rejects(graphGet("https://graph.example/x", "t"), SystemFailureError),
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
  const auth = new GraphAuth(tmpSecrets(), "c", "t");
  await assert.rejects(
    auth.token(),
    new GraphError("not signed in to Microsoft: sign in with /inbox login outlook"),
  );
  await graphAuthRetiredHandsOutNoTokenEvenOneItHolds();
});

async function graphAuthRetiredHandsOutNoTokenEvenOneItHolds(): Promise<void> {
  const http = (async () =>
    new Response(
      JSON.stringify({ access_token: "at", refresh_token: "rt", expires_in: 3600 }),
    )) as unknown as typeof fetch;
  const open = async (url: string): Promise<void> => {
    const query = new URL(url).searchParams;
    const port = new URL(query.get("redirect_uri") as string).port;
    await fetch(`http://127.0.0.1:${port}/?code=x&state=${query.get("state")}`);
  };
  const auth = new GraphAuth(tmpSecrets(), "c", "t", { fetchFn: http, openUrl: open });
  await auth.login();
  assert.equal(await auth.token(), "at");
  auth.retire();
  await assert.rejects(auth.token(), /not signed in to Microsoft/);
}

test("test_graph_auth_login_says_why_it_ended_without_a_code", async () => {
  const strays: number[] = [];
  const open = async (url: string): Promise<void> => {
    const query = new URL(url).searchParams;
    const base = `http://127.0.0.1:${new URL(query.get("redirect_uri") as string).port}`;
    strays.push((await fetch(`${base}/favicon.ico`)).status);
    const why = new URLSearchParams({
      state: query.get("state") as string,
      error_description: "no",
    });
    await fetch(`${base}/?${why}`);
  };
  const auth = new GraphAuth(tmpSecrets(), "c", "t", { fetchFn: fetch, openUrl: open });
  await assert.rejects(auth.login(), new GraphError("not signed in to Microsoft: no"));
  assert.deepEqual(strays, [404]);
  await graphAuthLoginThatGetsNoAnswerInTimeSaysSoNotToSignIn();
  await graphAuthSaysANetworkErrorAtTheTokenEndpoint();
  await graphAuthSaysTheErrorOfARedirectThatHasNoDescription();
});

async function graphAuthLoginThatGetsNoAnswerInTimeSaysSoNotToSignIn(): Promise<void> {
  const auth = new GraphAuth(tmpSecrets(), "c", "t", {
    fetchFn: fetch,
    openUrl: async (): Promise<void> => {},
    waitMs: 20,
  });
  await assert.rejects(
    auth.login(),
    new GraphError("not signed in to Microsoft: no answer from the browser in time"),
  );
}

async function graphAuthSaysANetworkErrorAtTheTokenEndpoint(): Promise<void> {
  const http = (async () => {
    throw new Error("ECONNREFUSED");
  }) as unknown as typeof fetch;
  const open = async (url: string): Promise<void> => {
    const query = new URL(url).searchParams;
    const port = new URL(query.get("redirect_uri") as string).port;
    await fetch(`http://127.0.0.1:${port}/?code=x&state=${query.get("state")}`);
  };
  const auth = new GraphAuth(tmpSecrets(), "c", "t", { fetchFn: http, openUrl: open });
  await assert.rejects(auth.login(), SystemFailureError);
}

async function graphAuthSaysTheErrorOfARedirectThatHasNoDescription(): Promise<void> {
  const open = async (url: string): Promise<void> => {
    const query = new URL(url).searchParams;
    const port = new URL(query.get("redirect_uri") as string).port;
    await fetch(`http://127.0.0.1:${port}/?state=${query.get("state")}&error=access_denied`);
  };
  const auth = new GraphAuth(tmpSecrets(), "c", "t", { fetchFn: fetch, openUrl: open });
  await assert.rejects(auth.login(), new GraphError("not signed in to Microsoft: access_denied"));
}
