import type { ServerResponse } from "node:http";
import type { Users } from "../../core/users.ts";
import { COOKIE, field, type HttpRoute, type Req, sendJson } from "../http.ts";

const SESSION_COOKIE_AGE_S: number = 30 * 86400;

function sessionCookie(key: string, scheme: string): Record<string, string> {
  const secure = scheme === "https" ? "; Secure" : "";
  return {
    "set-cookie": `${COOKIE}=${key}; HttpOnly; Max-Age=${SESSION_COOKIE_AGE_S}; Path=/; SameSite=strict${secure}`,
  };
}

export function sessionRoutes(users: Users | null): HttpRoute[] {
  async function signIn(request: Req, response: ServerResponse): Promise<void> {
    const key = field(await request.json(), "key").trim();
    if (users && users.userOfKey(key) === null)
      return sendJson(response, { error: "unknown key" }, 401);
    sendJson(response, { ok: true }, 200, users ? sessionCookie(key, request.scheme) : {});
  }

  async function signOut(_request: Req, response: ServerResponse): Promise<void> {
    sendJson(response, { ok: true }, 200, {
      "set-cookie": `${COOKIE}=""; expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; Path=/; SameSite=lax`,
    });
  }

  return [
    [["POST"], /^\/api\/session$/, signIn],
    [["DELETE"], /^\/api\/session$/, signOut],
  ];
}
