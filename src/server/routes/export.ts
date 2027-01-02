import type { ServerResponse } from "node:http";
import { homedir, hostname } from "node:os";
import path from "node:path";
import { type RedactContext, Redactor } from "../../std/redact.ts";
import { asFormat, type Exported, exportLog } from "../export.ts";
import { type HttpRoute, type Req, sendJson } from "../http.ts";
import type { AppContext } from "../projects.ts";

type ExportDependencies = Pick<AppContext, "projects" | "auth" | "secrets" | "git">;

async function knownToThisMachine({
  auth,
  secrets,
  git,
}: ExportDependencies): Promise<RedactContext> {
  const identities: unknown[] = [
    process.env.USERNAME,
    process.env.USER,
    path.basename(homedir()),
    ...(git?.status().hosts.map((host) => host.user) ?? []),
  ];
  const account = await auth.status().catch((): { email?: unknown; name?: unknown } => ({}));
  identities.push(account.email, account.name);
  return {
    secrets: secrets.redactable(),
    identities: identities.filter((identity): identity is string => typeof identity === "string"),
    host: hostname(),
  };
}

function sendAttachment(response: ServerResponse, file: Exported): void {
  const data = Buffer.from(file.body, "utf-8");
  response.writeHead(200, {
    "content-type": file.type,
    "content-length": data.length,
    "content-disposition": `attachment; filename="${file.name}"`,
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(data);
}

async function download(
  dependencies: ExportDependencies,
  request: Req,
  response: ServerResponse,
): Promise<void> {
  const format = asFormat(request.query.get("format") ?? "md");
  const raw = request.query.get("raw") ?? "0";
  if (format === null) return sendJson(response, { error: "format is md or html" }, 400);
  if (raw !== "0" && raw !== "1") return sendJson(response, { error: "raw is 0 or 1" }, 400);
  if (raw === "1" && !request.user.admin) {
    const forAdmin = "keeping secrets and personal data is for the admin";
    return sendJson(response, { error: forAdmin }, 403);
  }
  const project = dependencies.projects.forRequest(request);
  const channel = request.query.get("channel") ?? "";
  const messages = project.log.load(channel);
  if (messages.length === 0)
    return sendJson(response, { error: "nothing is logged in that chat" }, 404);
  const file = exportLog(messages, {
    format,
    channel,
    repo: dependencies.projects.label(project),
    now: new Date(),
    redactor: raw === "1" ? null : new Redactor(await knownToThisMachine(dependencies)),
  });
  sendAttachment(response, file);
}

export function exportRoutes(dependencies: ExportDependencies): HttpRoute[] {
  return [
    [
      ["GET"],
      /^\/api\/export$/,
      (request: Req, response: ServerResponse): Promise<void> =>
        download(dependencies, request, response),
    ],
  ];
}
