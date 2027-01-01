/**
 * Mobile pairing, device management, and end-to-end encrypted RPC & SSE stream routes.
 *
 * Local-only admin routes (`/api/mobile`, `/api/mobile/pair/start`, `/api/mobile/devices/:id`)
 * are locked to `LocalOnly` by `RemoteGate`. Only the 3 encrypted remote endpoints
 * (`/api/mobile/pair/finish`, `/api/mobile/rpc`, `/api/mobile/stream`) are exposed remotely.
 */
import type { ServerResponse } from "node:http";
import { hostname } from "node:os";
import { MobileAuthError, MobilePairError } from "../../core/mobile.ts";
import type {
  AreaReply,
  E2eEnvelope,
  E2eRpcRequest,
  E2eRpcResponse,
  E2eStreamOpen,
  MobileStatus,
  PairingFinishBody,
} from "../../core/wire.ts";
import { resolveReal } from "../../std/compat.ts";
import { DecryptError, ReplayError } from "../../std/e2e.ts";
import { resolveMobileOrigin } from "../commands/mobile.ts";
import {
  adminOnly,
  BadRequest,
  dispatchLocal,
  field,
  type RemotePolicy,
  type Req,
  type Route,
  sendJson,
  sse,
} from "../http.ts";
import { folderRefusal, type Projects, type Server } from "../projects.ts";

/** Exact decrypted `(method, pathname)` pairs allowed through `POST /api/mobile/rpc`. */
const MOBILE_ALLOWLIST: readonly (readonly [string, RegExp])[] = [
  ["GET", /^\/api\/status$/],
  ["GET", /^\/api\/projects$/],
  ["GET", /^\/api\/chats$/],
  ["GET", /^\/api\/log$/],
  ["POST", /^\/api\/lobby$/],
  ["POST", /^\/api\/lobby\/stop$/],
  ["POST", /^\/api\/lobby\/withdraw$/],
  ["GET", /^\/api\/queues$/],
  ["POST", /^\/api\/queue\/next$/],
  ["POST", /^\/api\/queue\/take$/],
  ["GET", /^\/api\/slips$/],
  ["POST", /^\/api\/slips\/answer$/],
  ["POST", /^\/api\/copy$/],
  ["GET", /^\/api\/changes$/],
  ["GET", /^\/api\/changes\/diff$/],
  ["GET", /^\/api\/features$/],
  ["POST", /^\/api\/features\/[^/]+\/(?:retry|fix|cancel|urgent)$/],
  ["GET", /^\/api\/features\/[^/]+\/shots\/[^/]+$/],
  ["GET", /^\/api\/jobs$/],
  ["POST", /^\/api\/agents\/stop$/],
  ["GET", /^\/api\/settings$/],
];

const RPC_METHODS = new Set(["GET", "POST", "DELETE"]);

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function isAllowedMobileRoute(method: string, reqPath: string): boolean {
  if (!reqPath.startsWith("/") || reqPath.startsWith("//")) return false;
  if (reqPath.includes("\\") || hasControlChar(reqPath)) return false;
  const q = reqPath.indexOf("?");
  const rawPath = q < 0 ? reqPath : reqPath.slice(0, q);
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return false;
  }
  if (decoded.includes("\\") || hasControlChar(decoded)) return false;
  if (decoded.split("/").includes("..")) return false;
  return MOBILE_ALLOWLIST.some(([m, pattern]) => m === method && pattern.test(decoded));
}

function resolveKnownRepo(projects: Projects, repo: unknown): string | null {
  if (typeof repo !== "string" || repo === "") return null;
  if (folderRefusal(repo) !== null) return null;
  const resolved = resolveReal(repo);
  return projects.known("").includes(resolved) ? resolved : null;
}

async function readOptionalJson(req: Req): Promise<Record<string, unknown>> {
  if (req.header("content-length") === "0") return {};
  const chunks: Buffer[] = [];
  for await (const c of req.raw) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString("utf-8").trim();
  if (raw === "") return {};
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new BadRequest("the body is not valid JSON");
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new BadRequest("the body must be a JSON object");
  }
  return body as Record<string, unknown>;
}

export function mobileRoutes(
  s: Pick<Server, "projects" | "mobile" | "nothing" | "host">,
  apiRoutes: readonly Route[],
  remotePolicy: RemotePolicy,
): Route[] {
  const { projects, mobile, nothing } = s;
  const hostName = () => s.host ?? hostname();

  const unavailable = (res: ServerResponse): void =>
    sendJson(res, { error: "not available in this app" }, 404);

  const getStatus = adminOnly(async (_req, res) => {
    if (!mobile) return unavailable(res);
    sendJson(res, mobile.status());
  });

  const postCommand = adminOnly(async (req, res) => {
    if (!mobile) return unavailable(res);
    const command = field(await req.json(), "command").trim();
    const first = command.split(/\s+/)[0];
    if (first !== "/mobile") {
      return sendJson(res, { error: `not a command of this area: ${first}` }, 400);
    }
    const p = projects.of(req);
    const said: string[] = [];
    const ok = await p.commands.run(command, {
      chat: "",
      kit: nothing,
      admin: req.user.admin,
      via: "web",
      say: async (t) => void said.push(t),
    });
    const body: AreaReply<MobileStatus> = { reply: said.join("\n"), ok, status: mobile.status() };
    sendJson(res, body);
  });

  const pairStart = adminOnly(async (req, res) => {
    if (!mobile) return unavailable(res);
    const body = await readOptionalJson(req);
    let current: ReturnType<RemotePolicy>;
    try {
      current = remotePolicy();
    } catch {
      return sendJson(res, { error: "enable remote access first" }, 400);
    }
    if (!current.on) {
      return sendJson(res, { error: "enable remote access first" }, 400);
    }
    if (mobile.publicUrl() === null) {
      return sendJson(res, { error: "set this computer's public HTTPS URL first" }, 400);
    }
    const explicit = typeof body.mobile_origin === "string" ? body.mobile_origin : undefined;
    const origin = resolveMobileOrigin(explicit, current.origins);
    if (origin === null) {
      return sendJson(
        res,
        { error: "configure a concrete mobile web origin (https://... or loopback, not *)" },
        400,
      );
    }
    try {
      sendJson(res, await mobile.startPairing(origin, hostName()));
    } catch (e) {
      if (e instanceof MobilePairError) return sendJson(res, { error: e.message }, 400);
      throw e;
    }
  });

  const revokeDevice = adminOnly(async (req, res) => {
    if (!mobile) return unavailable(res);
    const id = req.params.id;
    if (!mobile.revoke(id)) {
      return sendJson(res, { error: `no paired device ${id}` }, 404);
    }
    sendJson(res, { ok: true, status: mobile.status() });
  });

  async function pairFinish(req: Req, res: ServerResponse): Promise<void> {
    if (!mobile) return unavailable(res);
    const body = (await req.json()) as unknown as PairingFinishBody;
    try {
      sendJson(res, await mobile.finishPairing(body, hostName()));
    } catch (e) {
      if (e instanceof MobilePairError) return sendJson(res, { error: e.message }, 400);
      throw e;
    }
  }

  async function rpc(req: Req, res: ServerResponse): Promise<void> {
    if (!mobile) return unavailable(res);
    const env = (await req.json()) as unknown as E2eEnvelope;
    let opened: Awaited<ReturnType<typeof mobile.openDeviceEnvelope<E2eRpcRequest>>>;
    try {
      opened = await mobile.openDeviceEnvelope<E2eRpcRequest>("c2s:rpc", env);
    } catch (e) {
      if (e instanceof MobileAuthError || e instanceof DecryptError) {
        return sendJson(res, { error: e.message }, 401);
      }
      if (e instanceof ReplayError) {
        return sendJson(res, { error: e.message }, 409);
      }
      throw e;
    }

    const sealAndSend = async (inner: E2eRpcResponse): Promise<void> => {
      const reply = await mobile.sealDeviceRpc(opened.deviceId, opened.key, opened.seq, inner);
      sendJson(res, reply, 200);
    };

    const payload = opened.payload;
    if (
      typeof payload !== "object" ||
      payload === null ||
      Array.isArray(payload) ||
      typeof payload.method !== "string" ||
      !RPC_METHODS.has(payload.method) ||
      typeof payload.path !== "string"
    ) {
      return sealAndSend({
        status: 400,
        content_type: "application/json",
        body: { error: "invalid rpc request" },
      });
    }

    if (!isAllowedMobileRoute(payload.method, payload.path)) {
      return sealAndSend({
        status: 403,
        content_type: "application/json",
        body: { error: "route not allowed for mobile" },
      });
    }

    let resolvedRepo: string | undefined;
    if (payload.repo !== undefined) {
      const known = resolveKnownRepo(projects, payload.repo);
      if (known === null) {
        return sealAndSend({
          status: 403,
          content_type: "application/json",
          body: { error: "unknown project: add it on the computer first" },
        });
      }
      resolvedRepo = known;
    }

    const local = await dispatchLocal(apiRoutes, {
      method: payload.method,
      url: payload.path,
      repo: resolvedRepo,
      body: payload.body,
      via: "mobile",
    });

    const ct = local.contentType;
    const mime = ct.split(";")[0].trim().toLowerCase();
    let rpcRes: E2eRpcResponse;
    if (mime === "application/json") {
      let parsed: unknown;
      try {
        parsed = JSON.parse(local.body.toString("utf-8"));
      } catch {
        parsed = null;
      }
      rpcRes = { status: local.status, content_type: ct, body: parsed };
    } else if (mime.startsWith("image/") || mime === "application/octet-stream") {
      rpcRes = {
        status: local.status,
        content_type: ct,
        body_b64: local.body.toString("base64"),
      };
    } else {
      rpcRes = {
        status: local.status,
        content_type: ct || "text/plain; charset=utf-8",
        text: local.body.toString("utf-8"),
      };
    }
    await sealAndSend(rpcRes);
  }

  async function stream(req: Req, res: ServerResponse): Promise<void> {
    if (!mobile) return unavailable(res);
    const env = (await req.json()) as unknown as E2eEnvelope;
    let opened: Awaited<ReturnType<typeof mobile.openDeviceEnvelope<E2eStreamOpen>>>;
    try {
      opened = await mobile.openDeviceEnvelope<E2eStreamOpen>("c2s:stream", env);
    } catch (e) {
      if (e instanceof MobileAuthError || e instanceof DecryptError) {
        return sendJson(res, { error: e.message }, 401);
      }
      if (e instanceof ReplayError) {
        return sendJson(res, { error: e.message }, 409);
      }
      throw e;
    }

    const payload = opened.payload;
    if (
      typeof payload !== "object" ||
      payload === null ||
      Array.isArray(payload) ||
      typeof payload.stream_id !== "string" ||
      payload.stream_id.trim() === ""
    ) {
      return sendJson(res, { error: "invalid stream open request" }, 400);
    }

    const resolvedRepo = resolveKnownRepo(projects, payload.repo);
    if (resolvedRepo === null) {
      return sendJson(res, { error: "unknown project: add it on the computer first" }, 403);
    }

    const ctrl = new AbortController();
    const unregister = mobile.registerStream(opened.deviceId, ctrl);
    if (ctrl.signal.aborted) {
      unregister();
      return sendJson(res, { error: "unknown or revoked device" }, 401);
    }

    const channels = projects.for("", resolvedRepo).channels;
    const q = channels.subscribe();
    let seq = 0;
    try {
      await sse(res, async function* (clientGone) {
        const combined = AbortSignal.any([clientGone, ctrl.signal]);
        while (!combined.aborted) {
          const msg = await q.get(combined);
          if (combined.aborted) break;
          const frame = await mobile.sealDeviceStream(
            opened.deviceId,
            opened.key,
            payload.stream_id,
            ++seq,
            msg,
          );
          if (combined.aborted) break;
          yield JSON.stringify(frame);
        }
      });
    } finally {
      channels.unsubscribe(q);
      unregister();
    }
  }

  return [
    [["GET"], /^\/api\/mobile$/, getStatus],
    [["POST"], /^\/api\/mobile$/, postCommand],
    [["POST"], /^\/api\/mobile\/pair\/start$/, pairStart],
    [["DELETE"], /^\/api\/mobile\/devices\/(?<id>[^/]+)$/, revokeDevice],
    [["POST"], /^\/api\/mobile\/pair\/finish$/, pairFinish],
    [["POST"], /^\/api\/mobile\/rpc$/, rpc],
    [["POST"], /^\/api\/mobile\/stream$/, stream],
  ];
}
