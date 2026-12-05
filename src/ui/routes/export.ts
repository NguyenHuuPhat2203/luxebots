/** GET /api/export: a channel's log as a Markdown or HTML file, with its secrets and personal data taken out unless the admin asks to keep them. */
import type { ServerResponse } from "node:http";
import { homedir, hostname } from "node:os";
import path from "node:path";
import { type RedactContext, Redactor } from "../../std/redact.ts";
import { asFormat, exportLog } from "../export.ts";
import { type Req, type Route, sendJson } from "../http.ts";
import type { Server } from "../projects.ts";

/** What this machine knows that an export must not carry: the store's values, the account, the OS user, the host. */
async function knownToThisMachine(
  s: Pick<Server, "auth" | "secrets" | "git">,
): Promise<RedactContext> {
  const secrets: Record<string, string> = {};
  for (const { name, set } of s.secrets.list()) {
    const value = set ? s.secrets.get(name) : null;
    if (value !== null) secrets[name] = value;
  }
  const identities = [
    process.env.USERNAME,
    process.env.USER,
    path.basename(homedir()),
    ...(s.git?.status().hosts.map((h) => h.user) ?? []),
  ];
  // the account is one of several identities: when the CLI cannot say it, the rest still go
  const account = await s.auth.status().catch((): { email?: unknown; name?: unknown } => ({}));
  for (const field of [account.email, account.name]) {
    if (typeof field === "string") identities.push(field);
  }
  return {
    secrets,
    identities: identities.filter((i): i is string => typeof i === "string"),
    host: hostname(),
  };
}

export function exportRoutes(s: Pick<Server, "projects" | "auth" | "secrets" | "git">): Route[] {
  async function download(req: Req, res: ServerResponse): Promise<void> {
    const format = asFormat(req.query.get("format") ?? "md");
    const raw = req.query.get("raw") ?? "0";
    if (format === null) return sendJson(res, { error: "format is md or html" }, 400);
    if (raw !== "0" && raw !== "1") return sendJson(res, { error: "raw is 0 or 1" }, 400);
    if (raw === "1" && !req.user.admin) {
      return sendJson(res, { error: "keeping secrets and personal data is for the admin" }, 403);
    }
    const p = s.projects.of(req);
    const channel = req.query.get("channel") ?? "";
    const msgs = p.log.load(channel);
    if (msgs.length === 0) return sendJson(res, { error: "nothing is logged in that chat" }, 404);
    const file = exportLog(msgs, {
      format,
      channel,
      repo: s.projects.label(p),
      now: new Date(),
      redactor: raw === "1" ? null : new Redactor(await knownToThisMachine(s)),
    });
    const data = Buffer.from(file.body, "utf-8");
    res.writeHead(200, {
      "content-type": file.type,
      "content-length": data.length,
      "content-disposition": `attachment; filename="${file.name}"`,
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    res.end(data);
  }

  return [[["GET"], /^\/api\/export$/, download]];
}
