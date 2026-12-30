/**
 * The web UI's login (company server): the key goes into a cookie that scripts cannot read
 * and other sites cannot send; the browser's EventSource takes no header.
 */
import type { ServerResponse } from "node:http";
import type { Users } from "../../core/users.ts";
import { COOKIE, field, type HttpRoute, type Req, sendJson } from "../http.ts";

export function sessionRoutes(users: Users | null): HttpRoute[] {
  async function signIn(req: Req, res: ServerResponse): Promise<void> {
    const k = field(await req.json(), "key").trim();
    if (users && users.who(k) === null) return sendJson(res, { error: "unknown key" }, 401);
    const cookie = users
      ? {
          "set-cookie": `${COOKIE}=${k}; HttpOnly; Max-Age=${30 * 86400}; Path=/; SameSite=strict${
            req.scheme === "https" ? "; Secure" : ""
          }`,
        }
      : {};
    sendJson(res, { ok: true }, 200, cookie);
  }

  async function signOut(_: Req, res: ServerResponse): Promise<void> {
    sendJson(res, { ok: true }, 200, {
      "set-cookie": `${COOKIE}=""; expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; Path=/; SameSite=lax`,
    });
  }

  return [
    [["POST"], /^\/api\/session$/, signIn],
    [["DELETE"], /^\/api\/session$/, signOut],
  ];
}
