import type { ServerResponse } from "node:http";
import { hostname } from "node:os";
import { DecryptError, ReplayError } from "../../core/e2e.ts";
import { MobileAuthError, type MobileDevices, MobilePairError } from "../../core/mobile.ts";
import type {
  AreaReply,
  E2eEnvelope,
  E2eRpcRequest,
  E2eRpcResponse,
  E2eStreamOpen,
  MobileStatus,
  PairingFinishBody,
} from "../../core/wire.ts";
import { resolveReal } from "../../std/files.ts";
import { isRecord } from "../../std/values.ts";
import { resolveMobileOrigin } from "../commands/mobile.ts";
import {
  adminOnly,
  BadRequest,
  dispatchLocal,
  field,
  type HttpRoute,
  type LocalResponse,
  type RemotePolicy,
  type Req,
  sendJson,
  sse,
} from "../http.ts";
import { type AppContext, folderRefusal, type Projects } from "../projects.ts";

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

const RPC_METHODS: ReadonlySet<string> = new Set(["GET", "POST", "DELETE"]);
const ASCII_SPACE: number = 0x20;
const ASCII_DEL: number = 0x7f;

type MobileContext = Pick<AppContext, "projects" | "mobile" | "nothing">;

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code: number = text.charCodeAt(i);
    if (code < ASCII_SPACE || code === ASCII_DEL) return true;
  }
  return false;
}

function isAllowedMobileRoute(method: string, requestPath: string): boolean {
  if (!requestPath.startsWith("/") || requestPath.startsWith("//")) return false;
  if (requestPath.includes("\\") || hasControlChar(requestPath)) return false;
  const queryStart: number = requestPath.indexOf("?");
  const rawPath: string = queryStart < 0 ? requestPath : requestPath.slice(0, queryStart);
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return false;
  }
  if (decoded.includes("\\") || hasControlChar(decoded)) return false;
  if (decoded.split("/").includes("..")) return false;
  return MOBILE_ALLOWLIST.some(
    ([allowedMethod, pattern]) => allowedMethod === method && pattern.test(decoded),
  );
}

function resolveKnownRepo(projects: Projects, repo: unknown): string | null {
  if (typeof repo !== "string" || repo === "") return null;
  if (folderRefusal(repo) !== null) return null;
  const resolved: string = resolveReal(repo);
  return projects.workspacesOf("").includes(resolved) ? resolved : null;
}

async function readOptionalJson(request: Req): Promise<Record<string, unknown>> {
  if (request.header("content-length") === "0") return {};
  const chunks: Buffer[] = [];
  for await (const chunk of request.raw as AsyncIterable<Buffer>) chunks.push(chunk);
  const raw: string = Buffer.concat(chunks).toString("utf-8").trim();
  if (raw === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BadRequest("the body is not valid JSON");
  }
  if (!isRecord(parsed)) throw new BadRequest("the body must be a JSON object");
  return parsed;
}

function sendUnavailable(response: ServerResponse): void {
  sendJson(response, { error: "not available in this app" }, 404);
}

function mapLocalResponse(local: LocalResponse): E2eRpcResponse {
  const contentType: string = local.contentType;
  const mime: string = contentType.split(";")[0].trim().toLowerCase();
  if (mime === "application/json") {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(local.body.toString("utf-8"));
    } catch {
      parsed = null;
    }
    return { status: local.status, content_type: contentType, body: parsed };
  }
  if (mime.startsWith("image/") || mime === "application/octet-stream") {
    return {
      status: local.status,
      content_type: contentType,
      body_b64: local.body.toString("base64"),
    };
  }
  return {
    status: local.status,
    content_type: contentType || "text/plain; charset=utf-8",
    text: local.body.toString("utf-8"),
  };
}

function sendEnvelopeError(response: ServerResponse, error: unknown): boolean {
  if (error instanceof MobileAuthError || error instanceof DecryptError) {
    sendJson(response, { error: error.message }, 401);
    return true;
  }
  if (error instanceof ReplayError) {
    sendJson(response, { error: error.message }, 409);
    return true;
  }
  return false;
}

function isRpcPayload(payload: unknown): payload is E2eRpcRequest {
  return (
    isRecord(payload) &&
    typeof payload.method === "string" &&
    RPC_METHODS.has(payload.method) &&
    typeof payload.path === "string"
  );
}

function isStreamOpenPayload(payload: unknown): payload is E2eStreamOpen {
  return (
    isRecord(payload) && typeof payload.stream_id === "string" && payload.stream_id.trim() !== ""
  );
}

async function resolveRpcOutcome(
  projects: Projects,
  apiRoutes: readonly HttpRoute[],
  payload: unknown,
): Promise<E2eRpcResponse> {
  if (!isRpcPayload(payload)) {
    return {
      status: 400,
      content_type: "application/json",
      body: { error: "invalid rpc request" },
    };
  }
  if (!isAllowedMobileRoute(payload.method, payload.path)) {
    return {
      status: 403,
      content_type: "application/json",
      body: { error: "route not allowed for mobile" },
    };
  }
  let resolvedRepo: string | undefined;
  if (payload.repo !== undefined) {
    const known: string | null = resolveKnownRepo(projects, payload.repo);
    if (known === null) {
      return {
        status: 403,
        content_type: "application/json",
        body: { error: "unknown project: add it on the computer first" },
      };
    }
    resolvedRepo = known;
  }
  const local: LocalResponse = await dispatchLocal(apiRoutes, {
    method: payload.method,
    url: payload.path,
    repo: resolvedRepo,
    body: payload.body,
    via: "mobile",
  });
  return mapLocalResponse(local);
}

function pairingOriginError(
  mobile: MobileDevices,
  remotePolicy: RemotePolicy,
  explicit: string | undefined,
): { readonly origin: string } | { readonly error: string } {
  let current: ReturnType<RemotePolicy>;
  try {
    current = remotePolicy();
  } catch {
    return { error: "enable remote access first" };
  }
  if (!current.on) return { error: "enable remote access first" };
  if (mobile.publicUrl() === null) return { error: "set this computer's public HTTPS URL first" };
  const origin: string | null = resolveMobileOrigin(explicit, current.origins);
  if (origin === null) {
    return { error: "configure a concrete mobile web origin (https://... or loopback, not *)" };
  }
  return { origin };
}

export function mobileLocalRoutes(context: MobileContext, remotePolicy: RemotePolicy): HttpRoute[] {
  const { projects, mobile, nothing } = context;

  const getStatus = adminOnly(async (_request: Req, response: ServerResponse): Promise<void> => {
    if (!mobile) return sendUnavailable(response);
    sendJson(response, mobile.status());
  });

  const postCommand = adminOnly(async (request: Req, response: ServerResponse): Promise<void> => {
    if (!mobile) return sendUnavailable(response);
    const command: string = field(await request.json(), "command").trim();
    const first: string = command.split(/\s+/)[0];
    if (first !== "/mobile") {
      return sendJson(response, { error: `not a command of this area: ${first}` }, 400);
    }
    const project = projects.forRequest(request);
    const said: string[] = [];
    const ok: boolean = await project.commands.run(command, {
      chat: "",
      kit: nothing,
      admin: request.user.admin,
      via: "web",
      say: async (text: string): Promise<void> => void said.push(text),
    });
    const body: AreaReply<MobileStatus> = { reply: said.join("\n"), ok, status: mobile.status() };
    sendJson(response, body);
  });

  const pairStart = adminOnly(async (request: Req, response: ServerResponse): Promise<void> => {
    if (!mobile) return sendUnavailable(response);
    const body = await readOptionalJson(request);
    const explicit: string | undefined =
      typeof body.mobile_origin === "string" ? body.mobile_origin : undefined;
    const checked = pairingOriginError(mobile, remotePolicy, explicit);
    if ("error" in checked) return sendJson(response, { error: checked.error }, 400);
    try {
      sendJson(response, await mobile.startPairing(checked.origin, hostname()));
    } catch (error) {
      if (error instanceof MobilePairError)
        return sendJson(response, { error: error.message }, 400);
      throw error;
    }
  });

  const revokeDevice = adminOnly(async (request: Req, response: ServerResponse): Promise<void> => {
    if (!mobile) return sendUnavailable(response);
    const id: string = request.params.id;
    if (!mobile.revoke(id)) return sendJson(response, { error: `no paired device ${id}` }, 404);
    sendJson(response, { ok: true, status: mobile.status() });
  });

  return [
    [["GET"], /^\/api\/mobile$/, getStatus],
    [["POST"], /^\/api\/mobile$/, postCommand],
    [["POST"], /^\/api\/mobile\/pair\/start$/, pairStart],
    [["DELETE"], /^\/api\/mobile\/devices\/(?<id>[^/]+)$/, revokeDevice],
  ];
}

export function mobileRemoteRoutes(
  context: MobileContext,
  apiRoutes: readonly HttpRoute[],
): HttpRoute[] {
  const { projects, mobile } = context;

  async function pairFinish(request: Req, response: ServerResponse): Promise<void> {
    if (!mobile) return sendUnavailable(response);
    const body = (await request.json()) as unknown as PairingFinishBody;
    try {
      sendJson(response, await mobile.finishPairing(body, hostname()));
    } catch (error) {
      if (error instanceof MobilePairError)
        return sendJson(response, { error: error.message }, 400);
      throw error;
    }
  }

  async function rpc(request: Req, response: ServerResponse): Promise<void> {
    if (!mobile) return sendUnavailable(response);
    const envelope = (await request.json()) as unknown as E2eEnvelope;
    let opened: Awaited<ReturnType<typeof mobile.openDeviceEnvelope<E2eRpcRequest>>>;
    try {
      opened = await mobile.openDeviceEnvelope<E2eRpcRequest>("c2s:rpc", envelope);
    } catch (error) {
      if (sendEnvelopeError(response, error)) return;
      throw error;
    }
    const inner: E2eRpcResponse = await resolveRpcOutcome(projects, apiRoutes, opened.payload);
    const reply = await mobile.sealDeviceRpc(opened.deviceId, opened.key, opened.seq, inner);
    sendJson(response, reply, 200);
  }

  async function stream(request: Req, response: ServerResponse): Promise<void> {
    if (!mobile) return sendUnavailable(response);
    const envelope = (await request.json()) as unknown as E2eEnvelope;
    let opened: Awaited<ReturnType<typeof mobile.openDeviceEnvelope<E2eStreamOpen>>>;
    try {
      opened = await mobile.openDeviceEnvelope<E2eStreamOpen>("c2s:stream", envelope);
    } catch (error) {
      if (sendEnvelopeError(response, error)) return;
      throw error;
    }
    if (!isStreamOpenPayload(opened.payload)) {
      return sendJson(response, { error: "invalid stream open request" }, 400);
    }
    const resolvedRepo: string | null = resolveKnownRepo(projects, opened.payload.repo);
    if (resolvedRepo === null) {
      return sendJson(response, { error: "unknown project: add it on the computer first" }, 403);
    }
    await runEncryptedStream(mobile, projects, response, {
      deviceId: opened.deviceId,
      key: opened.key,
      streamId: opened.payload.stream_id,
      repo: resolvedRepo,
    });
  }

  return [
    [["POST"], /^\/api\/mobile\/pair\/finish$/, pairFinish],
    [["POST"], /^\/api\/mobile\/rpc$/, rpc],
    [["POST"], /^\/api\/mobile\/stream$/, stream],
  ];
}

interface EncryptedStreamTarget {
  readonly deviceId: string;
  readonly key: Awaited<ReturnType<MobileDevices["openDeviceEnvelope"]>>["key"];
  readonly streamId: string;
  readonly repo: string;
}

async function runEncryptedStream(
  mobile: MobileDevices,
  projects: Projects,
  response: ServerResponse,
  target: EncryptedStreamTarget,
): Promise<void> {
  const controller: AbortController = new AbortController();
  const unregister: () => void = mobile.registerStream(target.deviceId, controller);
  if (controller.signal.aborted) {
    unregister();
    return sendJson(response, { error: "unknown or revoked device" }, 401);
  }
  const channels = projects.projectOf("", target.repo).channels;
  const subscription = channels.subscribe();
  let seq: number = 0;
  try {
    await sse(response, async function* (clientGone: AbortSignal) {
      const combined: AbortSignal = AbortSignal.any([clientGone, controller.signal]);
      while (!combined.aborted) {
        const message = await subscription.get(combined);
        if (combined.aborted) break;
        const frame = await mobile.sealDeviceStream(
          target.deviceId,
          target.key,
          target.streamId,
          ++seq,
          message,
        );
        if (combined.aborted) break;
        yield JSON.stringify(frame);
      }
    });
  } finally {
    channels.unsubscribe(subscription);
    unregister();
  }
}
