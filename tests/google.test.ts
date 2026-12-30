import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { GoogleAuth, GoogleError, googleGet } from "../src/mail/google.ts";
import { SystemFailureError } from "../src/std/errors.ts";
import { tmpSecrets } from "./support/helpers.ts";

const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const CAL_SCOPE = "https://www.googleapis.com/auth/calendar.readonly";

async function withFetch(stub: typeof fetch, run: () => Promise<void>): Promise<void> {
  const real = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    await run();
  } finally {
    globalThis.fetch = real;
  }
}

function browser(opened: string[], extra = "code=x"): (url: string) => Promise<void> {
  return async (url: string): Promise<void> => {
    opened.push(url);
    const query = new URL(url).searchParams;
    const port = new URL(query.get("redirect_uri") as string).port;
    setTimeout(() => {
      fetch(`http://127.0.0.1:${port}/?${extra}&state=${query.get("state")}`).catch(() => {});
    }, 10);
  };
}

test("test_google_auth_signs_in_with_pkce_and_google_get_sends_the_token", async () => {
  const secrets = tmpSecrets({ "gmail.client_secret": "secret-1" });
  const claims = Buffer.from(JSON.stringify({ email: "me@gmail.com" })).toString("base64url");
  const sent: [string, string][] = [];
  const answers = [
    {
      access_token: "at1",
      refresh_token: "rt1",
      expires_in: 0,
      id_token: `h.${claims}.s`,
      scope: `openid email ${GMAIL_SCOPE} ${CAL_SCOPE}`,
    },
    { access_token: "at2", expires_in: 0 },
    { access_token: "at3", expires_in: 3600 },
  ];
  const http = (async (url: string, init: RequestInit) => {
    sent.push([url, String(init.body)]);
    return new Response(JSON.stringify(answers.shift()));
  }) as unknown as typeof fetch;
  const opened: string[] = [];
  const auth = new GoogleAuth(secrets, "client-1", { fetchFn: http, openUrl: browser(opened) });
  assert.equal(await auth.login(), "me@gmail.com");
  const url = new URL(opened[0] as string);
  const query = url.searchParams;
  assert.equal(`${url.origin}${url.pathname}`, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(query.get("redirect_uri") as string));
  assert.equal(query.get("client_id"), "client-1");
  assert.equal(query.get("response_type"), "code");
  assert.equal(query.get("scope"), `openid email ${GMAIL_SCOPE} ${CAL_SCOPE}`);
  assert.equal(query.get("code_challenge_method"), "S256");
  assert.equal(query.get("access_type"), "offline");
  assert.equal(query.get("prompt"), "consent");
  assert.ok(query.get("state"));
  assert.equal(sent[0]?.[0], "https://oauth2.googleapis.com/token");
  const body = new URLSearchParams(sent[0]?.[1]);
  assert.equal(body.get("grant_type"), "authorization_code");
  assert.equal(body.get("client_id"), "client-1");
  assert.equal(body.get("client_secret"), "secret-1");
  assert.equal(body.get("code"), "x");
  assert.equal(body.get("redirect_uri"), query.get("redirect_uri"));
  const verifier = body.get("code_verifier") as string;
  assert.equal(
    createHash("sha256").update(verifier).digest("base64url"),
    query.get("code_challenge"),
  );
  assert.equal(JSON.parse(secrets.get("gmail.oauth") as string).refresh_token, "rt1");
  assert.ok(secrets.list().find((r) => r.name === "gmail.oauth")?.verifiedAt);
  const later = new GoogleAuth(secrets, "client-1", { fetchFn: http, openUrl: browser([]) });
  assert.equal(await later.token(), "at2");
  const refresh = new URLSearchParams(sent[1]?.[1]);
  assert.equal(sent[1]?.[0], "https://oauth2.googleapis.com/token");
  assert.equal(refresh.get("grant_type"), "refresh_token");
  assert.equal(refresh.get("client_id"), "client-1");
  assert.equal(refresh.get("client_secret"), "secret-1");
  assert.equal(refresh.get("refresh_token"), "rt1");
  assert.equal(await later.token(), "at3");
  assert.equal(new URLSearchParams(sent[2]?.[1]).get("refresh_token"), "rt1");
  await googleGetSendsTheTokenAndReadsTheJson();
});

async function googleGetSendsTheTokenAndReadsTheJson(): Promise<void> {
  let auth = "";
  await withFetch(
    (async (_url: string, init: RequestInit) => {
      auth = String((init.headers as Record<string, string>).Authorization);
      return new Response(JSON.stringify({ messages: [1] }));
    }) as unknown as typeof fetch,
    async () => {
      assert.deepEqual(await googleGet("https://google.example/x", "tok"), { messages: [1] });
    },
  );
  assert.equal(auth, "Bearer tok");
}

test("test_google_auth_refuses_a_missing_permission_a_redirect_error_and_a_refused_token_call", async () => {
  const secrets = tmpSecrets();
  const http = (async () =>
    new Response(
      JSON.stringify({
        access_token: "at",
        refresh_token: "rt",
        expires_in: 3600,
        scope: `openid email ${CAL_SCOPE}`,
      }),
    )) as unknown as typeof fetch;
  const auth = new GoogleAuth(secrets, "c", { fetchFn: http, openUrl: browser([]) });
  await assert.rejects(
    auth.login(),
    new GoogleError(
      "not signed in to Google: Google did not let luxebots read Gmail: sign in again and tick it",
    ),
  );
  assert.equal(secrets.get("gmail.oauth"), null);
  await googleAuthWithARefusedRedirectSaysTheError();
  await googleAuthSaysTheErrorDescriptionOfARefusedTokenCallBeforeTheError();
});

async function googleAuthWithARefusedRedirectSaysTheError(): Promise<void> {
  const auth = new GoogleAuth(tmpSecrets(), "c", {
    fetchFn: fetch,
    openUrl: browser([], "error=access_denied"),
  });
  await assert.rejects(auth.login(), new GoogleError("not signed in to Google: access_denied"));
}

async function googleAuthSaysTheErrorDescriptionOfARefusedTokenCallBeforeTheError(): Promise<void> {
  const http = (async () =>
    new Response(
      JSON.stringify({ error: "invalid_grant", error_description: "Bad Request" }),
    )) as unknown as typeof fetch;
  const auth = new GoogleAuth(tmpSecrets(), "c", { fetchFn: http, openUrl: browser([]) });
  await assert.rejects(auth.login(), new GoogleError("not signed in to Google: Bad Request"));
  const bare = (async () =>
    new Response(JSON.stringify({ error: "invalid_client" }))) as unknown as typeof fetch;
  const auth2 = new GoogleAuth(tmpSecrets(), "c", { fetchFn: bare, openUrl: browser([]) });
  await assert.rejects(auth2.login(), new GoogleError("not signed in to Google: invalid_client"));
}

test("test_google_auth_with_nothing_kept_and_a_google_get_that_fails_say_what_happened", async () => {
  const none = new GoogleAuth(tmpSecrets(), "c");
  await assert.rejects(
    none.token(),
    new GoogleError("not signed in to Google: sign in with /inbox login gmail"),
  );
  const http = (async () =>
    new Response(
      JSON.stringify({
        access_token: "at",
        refresh_token: "rt",
        expires_in: 3600,
        scope: GMAIL_SCOPE,
      }),
    )) as unknown as typeof fetch;
  const auth = new GoogleAuth(tmpSecrets(), "c", { fetchFn: http, openUrl: browser([]) });
  await auth.login();
  assert.equal(await auth.token(), "at");
  auth.retire();
  await assert.rejects(auth.token(), /not signed in to Google/);
  const stub = (response: () => Response): typeof fetch =>
    (async () => response()) as unknown as typeof fetch;
  await withFetch(
    (async () => {
      throw new Error("ECONNRESET");
    }) as unknown as typeof fetch,
    () => assert.rejects(googleGet("https://google.example/x", "t"), SystemFailureError),
  );
  await withFetch(
    stub(() => new Response("", { status: 401 })),
    () =>
      assert.rejects(
        googleGet("https://google.example/x", "t"),
        new GoogleError("Google no longer accepts the sign-in: /inbox login gmail", 401),
      ),
  );
  const off = "Gmail API has not been used in project 1 before or it is disabled.";
  await withFetch(
    stub(() => new Response(JSON.stringify({ error: { message: off } }), { status: 403 })),
    () =>
      assert.rejects(googleGet("https://google.example/x", "t"), (error: unknown) => {
        assert.ok(error instanceof GoogleError);
        assert.equal(error.message, `Google answered HTTP 403: ${off}`);
        assert.equal(error.status, 403);
        return true;
      }),
  );
  await withFetch(
    stub(() => new Response("<html>gone</html>", { status: 404 })),
    () =>
      assert.rejects(googleGet("https://google.example/x", "t"), (error: unknown) => {
        assert.ok(error instanceof GoogleError);
        assert.equal(error.message, "Google answered HTTP 404");
        assert.equal(error.status, 404);
        return true;
      }),
  );
});
