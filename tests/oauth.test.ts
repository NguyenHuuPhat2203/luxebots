import assert from "node:assert/strict";
import { request } from "node:http";
import { test } from "node:test";
import { GoogleAuth } from "../src/mail/google.ts";
import { GraphAuth } from "../src/mail/microsoft_graph.ts";
import type { OAuth } from "../src/mail/oauth.ts";
import { tmpSecrets } from "./support/helpers.ts";

function statusOf(port: number, path: string): Promise<number> {
  return new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port, path }, (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    })
      .on("error", reject)
      .end();
  });
}

test("test_a_request_line_that_is_no_url_is_answered_404_while_a_sign_in_waits", async () => {
  const stop = new AbortController();
  const statuses: number[] = [];
  const auth = new GoogleAuth(tmpSecrets(), "id", {
    openUrl: async (url: string): Promise<void> => {
      const port = Number(new URL(new URL(url).searchParams.get("redirect_uri") ?? "").port);
      statuses.push(await statusOf(port, "//"));
      stop.abort();
    },
  });
  await assert.rejects(auth.login(stop.signal), { name: "AbortError" });
  assert.deepEqual(statuses, [404]);
});

test("test_a_removed_gmail_sign_in_is_revoked_at_google_and_the_token_is_dropped_even_offline", () => {
  const cache = JSON.stringify({
    access_token: "access",
    refresh_token: "refresh",
    expires_at: 0,
    username: "me@x",
  });
  const calls: [string, string][] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push([url, String(init.body)]);
    throw new TypeError("offline");
  }) as unknown as typeof fetch;
  const secrets = tmpSecrets({ "gmail.oauth": cache, "outlook.oauth": cache });
  const auths: OAuth[] = [
    new GoogleAuth(secrets, "id", { fetchFn }),
    new GraphAuth(secrets, "id", "tenant", { fetchFn }),
  ];
  for (const auth of auths) auth.retire();
  assert.deepEqual(calls, [["https://oauth2.googleapis.com/revoke", "token=refresh"]]);
  assert.equal(secrets.has("gmail.oauth"), false);
  assert.equal(secrets.has("outlook.oauth"), false);
});
