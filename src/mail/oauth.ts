import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Secrets } from "../core/secrets.ts";
import { errorText, SystemFailureError } from "../std/errors.ts";
import { openBrowser } from "../std/proc.ts";
import { isRecord } from "../std/values.ts";
import { CALL_TIMEOUT_MS } from "../std/web_call.ts";

const SIGN_IN_WAIT_MS: number = 300_000;
const REFRESH_MARGIN_S: number = 60;
const DEFAULT_TOKEN_LIFETIME_S: number = 3600;
const MS_PER_SECOND: number = 1000;
const PKCE_VERIFIER_BYTES: number = 32;
const STATE_BYTES: number = 16;

const DONE_PAGE: string =
  "<!doctype html><meta charset=utf-8><title>luxebots</title>" +
  "<p>Sign-in is done. You can close this window.</p>";

function stringOr(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

export function idClaims(idToken: unknown): Record<string, string> {
  if (typeof idToken !== "string") return {};
  try {
    const claims: unknown = JSON.parse(
      Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf-8"),
    );
    if (!isRecord(claims)) return {};
    return Object.fromEntries(
      Object.entries(claims).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

interface TokenCache {
  readonly access_token: string;
  readonly refresh_token: string;
  readonly expires_at: number;
  readonly username: string;
}

function tokenCacheOf(value: unknown): TokenCache | null {
  if (!isRecord(value)) return null;
  return {
    access_token: stringOr(value.access_token, ""),
    refresh_token: stringOr(value.refresh_token, ""),
    expires_at: Number(value.expires_at ?? 0),
    username: stringOr(value.username, ""),
  };
}

export interface TokenReply {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  id_token?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

export async function bearerGet(
  url: string,
  token: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  try {
    return await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, ...headers },
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch (error) {
    throw new SystemFailureError(`<urlopen error ${errorText(error)}>`);
  }
}

type RedirectOutcome =
  | { readonly kind: "redirect"; readonly query: URLSearchParams }
  | { readonly kind: "timeout" }
  | { readonly kind: "aborted" };

interface RedirectListener {
  readonly port: number;
  readonly outcome: Promise<RedirectOutcome>;
  close(): void;
}

interface RedirectWait {
  readonly state: string;
  readonly waitMs: number;
  readonly signal: AbortSignal | undefined;
}

async function listenForRedirect({
  state,
  waitMs,
  signal,
}: RedirectWait): Promise<RedirectListener> {
  const arrived: PromiseWithResolvers<RedirectOutcome> = Promise.withResolvers<RedirectOutcome>();
  const server: Server = createServer((request, response) => {
    const query: URLSearchParams | undefined = URL.parse(
      request.url ?? "/",
      "http://localhost",
    )?.searchParams;
    if (query?.get("state") !== state) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(DONE_PAGE);
    arrived.resolve({ kind: "redirect", query });
  });
  const listening: PromiseWithResolvers<void> = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  const timer: NodeJS.Timeout = setTimeout(() => arrived.resolve({ kind: "timeout" }), waitMs);
  const onAbort = (): void => arrived.resolve({ kind: "aborted" });
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) onAbort();
  const address: AddressInfo = server.address() as AddressInfo;
  return {
    port: address.port,
    outcome: arrived.promise,
    close: (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      server.close();
      server.closeAllConnections();
    },
  };
}

export interface OAuthOptions {
  fetchFn?: typeof fetch;
  openUrl?: (url: string) => Promise<void>;
  waitMs?: number;
  nowMs?: () => number;
}

export abstract class OAuth {
  protected readonly secrets: Secrets;
  private readonly secretName: string;
  private readonly fetchFn: typeof fetch;
  private readonly openUrl: (url: string) => Promise<void>;
  private readonly waitMs: number;
  private readonly nowMs: () => number;
  private isRetired: boolean = false;
  private refreshing: Promise<string> | null = null;

  constructor(secrets: Secrets, secretName: string, options: OAuthOptions = {}) {
    this.secrets = secrets;
    this.secretName = secretName;
    this.fetchFn = options.fetchFn ?? fetch;
    this.openUrl = options.openUrl ?? (async (url: string): Promise<void> => openBrowser(url));
    this.waitMs = options.waitMs ?? SIGN_IN_WAIT_MS;
    this.nowMs = options.nowMs ?? Date.now;
  }

  abstract readonly provider: string;
  protected abstract readonly command: string;
  protected abstract readonly authorizeUrl: string;
  protected abstract readonly tokenUrl: string;
  protected abstract readonly redirectHost: string;
  protected abstract errorFor(message: string): Error;
  protected abstract authorizeParameters(): Record<string, string>;
  protected abstract tokenParameters(): Record<string, string>;
  protected abstract accountName(reply: TokenReply): string;
  protected abstract readonly clientId: string;

  protected readonly revokeUrl: string | null = null;

  protected accept(_reply: TokenReply): void {}

  protected signedOut(why?: string): never {
    throw this.errorFor(
      `not signed in to ${this.provider}: ${why || `sign in with /inbox login ${this.command}`}`,
    );
  }

  private readCache(): TokenCache | null {
    const kept: string | null = this.secrets.get(this.secretName);
    return kept === null ? null : tokenCacheOf(JSON.parse(kept));
  }

  private async postToken(body: Record<string, string>): Promise<TokenReply> {
    let response: Response;
    try {
      response = await this.fetchFn(this.tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ ...this.tokenParameters(), ...body }),
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
    } catch (error) {
      throw new SystemFailureError(`<urlopen error ${errorText(error)}>`);
    }
    try {
      const reply: unknown = await response.json();
      if (isRecord(reply)) return reply;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    throw this.errorFor(`${this.provider} sign-in answered HTTP ${response.status}`);
  }

  private storeTokens(reply: TokenReply, username: string = ""): string {
    if (!reply.access_token) this.signedOut(reply.error_description || reply.error);
    const previous: TokenCache | null = this.readCache();
    const lifetimeS: number = Number(reply.expires_in ?? DEFAULT_TOKEN_LIFETIME_S);
    const cache: TokenCache = {
      access_token: reply.access_token,
      refresh_token: reply.refresh_token ?? previous?.refresh_token ?? "",
      expires_at: this.nowMs() / MS_PER_SECOND + lifetimeS,
      username: username || previous?.username || "",
    };
    if (!this.isRetired) {
      this.secrets.set(this.secretName, JSON.stringify(cache), { verified: true });
    }
    return reply.access_token;
  }

  private revoke(): void {
    if (this.revokeUrl === null) return;
    const cache: TokenCache | null = this.readCache();
    const token: string = cache?.refresh_token || cache?.access_token || "";
    if (token === "") return;
    this.fetchFn(this.revokeUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    }).catch((): void => {});
  }

  retire(): void {
    this.isRetired = true;
    try {
      this.revoke();
    } finally {
      this.secrets.drop(this.secretName);
    }
  }

  async login(signal?: AbortSignal): Promise<string> {
    const verifier: string = randomBytes(PKCE_VERIFIER_BYTES).toString("base64url");
    const state: string = randomBytes(STATE_BYTES).toString("base64url");
    const listener: RedirectListener = await listenForRedirect({
      state,
      waitMs: this.waitMs,
      signal,
    });
    try {
      const redirectUri: string = `http://${this.redirectHost}:${listener.port}`;
      await this.openUrl(this.authorizeAddress({ redirectUri, state, verifier }));
      const code: string = this.codeOf(await listener.outcome, signal);
      return await this.exchangeCode({ code, redirectUri, verifier });
    } finally {
      listener.close();
    }
  }

  private authorizeAddress(attempt: {
    redirectUri: string;
    state: string;
    verifier: string;
  }): string {
    const query: URLSearchParams = new URLSearchParams({
      client_id: this.clientId,
      response_type: "code",
      redirect_uri: attempt.redirectUri,
      ...this.authorizeParameters(),
      state: attempt.state,
      code_challenge: createHash("sha256").update(attempt.verifier).digest("base64url"),
      code_challenge_method: "S256",
    });
    return `${this.authorizeUrl}?${query}`;
  }

  private codeOf(outcome: RedirectOutcome, signal: AbortSignal | undefined): string {
    if (signal?.aborted) throw signal.reason ?? new DOMException("aborted", "AbortError");
    if (outcome.kind !== "redirect") this.signedOut("no answer from the browser in time");
    const code: string | null = outcome.query.get("code");
    if (!code) {
      this.signedOut(outcome.query.get("error_description") || outcome.query.get("error") || "");
    }
    return code;
  }

  private async exchangeCode(grant: {
    code: string;
    redirectUri: string;
    verifier: string;
  }): Promise<string> {
    const reply: TokenReply = await this.postToken({
      grant_type: "authorization_code",
      code: grant.code,
      redirect_uri: grant.redirectUri,
      code_verifier: grant.verifier,
    });
    if (reply.access_token) this.accept(reply);
    const name: string = this.accountName(reply);
    this.storeTokens(reply, name);
    return name;
  }

  private assertNotRetired(): void {
    if (this.isRetired) this.signedOut("the mailbox changed");
  }

  async token(): Promise<string> {
    this.assertNotRetired();
    const cache: TokenCache | null = this.readCache();
    if (cache && cache.expires_at - REFRESH_MARGIN_S > this.nowMs() / MS_PER_SECOND) {
      return cache.access_token;
    }
    if (!cache?.refresh_token) this.signedOut();
    this.refreshing ??= this.refresh(cache.refresh_token).finally(() => {
      this.refreshing = null;
    });
    const access: string = await this.refreshing;
    this.assertNotRetired();
    return access;
  }

  private async refresh(refreshToken: string): Promise<string> {
    const reply: TokenReply = await this.postToken({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    });
    return this.storeTokens(reply);
  }
}
