/**
 * Microsoft Graph, as far as it has nothing to do with mail: the owner's sign-in (authorization
 * code with PKCE in the system browser, tokens kept sealed by DPAPI) and the authenticated GET.
 * The inbox builds its mail source on these; this module never imports it.
 */
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { errorText, type Json, OSError } from "./compat.ts";

export const GRAPH = "https://graph.microsoft.com/v1.0";

/** Microsoft refused, or answered with something that is not an answer. */
export class GraphError extends Error {
  override name = "GraphError";
}

/** A Graph answer that lists things; the cursor is in one of the two links. */
export interface GraphPage<T> {
  value?: T[];
  "@odata.deltaLink"?: string;
  "@odata.nextLink"?: string;
}

/** One GET of Graph as the signed-in owner; the body as text, not HTML. */
export async function graphGet(url: string, token: string): Promise<Json> {
  const headers = {
    Authorization: `Bearer ${token}`,
    Prefer: 'outlook.body-content-type="text", odata.maxpagesize=50',
  };
  let res: Response;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
  } catch (e) {
    throw new OSError(`<urlopen error ${errorText(e)}>`);
  }
  if (res.status === 401) {
    throw new GraphError("Microsoft no longer accepts the sign-in: /inbox login");
  }
  if (!res.ok) throw new GraphError(`Microsoft Graph answered HTTP ${res.status}`);
  return (await res.json()) as Json;
}

const DPAPI =
  "Add-Type -AssemblyName System.Security;" +
  "$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());" +
  "$s=[Security.Cryptography.DataProtectionScope]::CurrentUser;" +
  "$o=[Security.Cryptography.ProtectedData]::#(#b,$null,$s);" +
  "[Console]::Out.Write([Convert]::ToBase64String($o))";

/** DPAPI through PowerShell, CurrentUser scope; the bytes go in and out as base64 on stdio. */
function dpapi(op: "Protect" | "Unprotect", data: Buffer): Promise<Buffer> {
  const script = DPAPI.replace("#(#b", `${op}($b`);
  return new Promise((resolve, reject) => {
    const child = execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, encoding: "utf-8" },
      (err, out) => (err ? reject(err) : resolve(Buffer.from(out.trim(), "base64"))),
    );
    child.stdin?.end(data.toString("base64"));
  });
}

/** Readable only by this Windows user (DPAPI); elsewhere the file mode protects it. */
async function seal(data: Buffer): Promise<Buffer> {
  return process.platform === "win32" ? dpapi("Protect", data) : data;
}

async function unseal(blob: Buffer): Promise<Buffer> {
  return process.platform === "win32" ? dpapi("Unprotect", blob) : blob;
}

/** The system browser, as Python's `webbrowser.open` does it. */
async function openBrowser(url: string): Promise<void> {
  const [cmd, args]: [string, string[]] =
    process.platform === "win32"
      ? ["explorer.exe", [url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  const child = spawn(cmd, args, {
    stdio: "ignore",
    windowsHide: true,
    detached: true,
  });
  child.on("error", () => {}); // no browser: the owner can paste the link, see `login`
  child.unref();
}

interface TokenCache {
  access_token: string;
  refresh_token: string;
  /** seconds since the epoch */
  expires_at: number;
  username: string;
}

/** What Microsoft's /token endpoint answers, as far as it is read. */
interface TokenReply {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  id_token?: string;
  error_description?: string;
}

/** Not signed in (or Microsoft refused the sign-in): say why, and stop. */
function signedOut(why?: string): never {
  throw new GraphError(`not signed in to Microsoft: ${why || "sign in with /inbox login"}`);
}

const DONE_PAGE =
  "<!doctype html><meta charset=utf-8><title>luxebots</title>" +
  "<p>Sign-in is done. You can close this window.</p>";

/**
 * Microsoft sign-in as the mailbox owner, in the system browser (authorization code with
 * PKCE to http://localhost on a free port). The tokens are kept in `file`, sealed for this
 * user. The app registration is the owner's: `clientId`, `tenantId` (not secrets).
 */
export class GraphAuth {
  static readonly SCOPES = ["Mail.Read"];
  /** asked for at sign-in; the mail works without it */
  static readonly CALENDAR = ["Calendars.Read"];

  private readonly file: string;
  private readonly clientId: string;
  private readonly authority: string;
  private readonly http: typeof fetch;
  private readonly open: (url: string) => Promise<void>;
  /** how long `login` waits for the owner in the browser */
  private readonly waitMs: number;
  private cache: TokenCache | null = null;
  private loaded: Promise<void> | null = null;
  private retired = false;

  /** `http` and `open` (the browser) are replaced in tests, and so is how long `login` waits. */
  constructor(
    file: string,
    clientId: string,
    tenantId: string,
    http: typeof fetch = fetch,
    open: (url: string) => Promise<void> = openBrowser,
    waitMs = 300_000,
  ) {
    this.file = file;
    this.clientId = clientId;
    this.authority = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0`;
    this.http = http;
    this.open = open;
    this.waitMs = waitMs;
  }

  private load(): Promise<void> {
    this.loaded ??= (async () => {
      if (existsSync(this.file)) {
        this.cache = JSON.parse(
          (await unseal(readFileSync(this.file))).toString("utf-8"),
        ) as TokenCache;
      }
    })();
    return this.loaded;
  }

  private async form(url: string, body: Record<string, string>): Promise<TokenReply> {
    let res: Response;
    try {
      res = await this.http(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(body),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (e) {
      throw new OSError(`<urlopen error ${errorText(e)}>`);
    }
    try {
      return (await res.json()) as TokenReply;
    } catch {
      throw new GraphError(`Microsoft sign-in answered HTTP ${res.status}`);
    }
  }

  /**
   * Remembers a token reply and writes the cache (unless retired); the access token it
   * carries.
   */
  private async keep(result: TokenReply, username = ""): Promise<string> {
    if (!result.access_token) signedOut(result.error_description);
    this.cache = {
      access_token: result.access_token,
      refresh_token: result.refresh_token ?? this.cache?.refresh_token ?? "",
      expires_at: Date.now() / 1000 + Number(result.expires_in ?? 3600),
      username: username || this.cache?.username || "",
    };
    const sealed = await seal(Buffer.from(JSON.stringify(this.cache), "utf-8"));
    if (!this.retired) {
      writeFileSync(this.file, sealed);
      chmodSync(this.file, 0o600);
    }
    return result.access_token;
  }

  /**
   * Another mailbox takes the file over: removes what is cached in it, and writes nothing
   * more (a sign-in or refresh still in flight ends without touching it).
   */
  retire(): void {
    this.retired = true;
    rmSync(this.file, { force: true });
  }

  /**
   * What msal sends: `openid profile offline_access Mail.Read` to /token, and the calendar
   * only on /authorize as an extra scope to consent to (declining it must not stop sign-in).
   */
  private scope(consent = false): string {
    const scopes = ["openid", "profile", "offline_access", ...GraphAuth.SCOPES];
    return (consent ? [...scopes, ...GraphAuth.CALENDAR] : scopes).join(" ");
  }

  /**
   * Opens the browser and waits for the owner (5 minutes; `signal` aborts). Returns who
   * signed in ("" when the token did not say).
   */
  async login(signal?: AbortSignal): Promise<string> {
    await this.load();
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = randomBytes(16).toString("base64url");
    const arrived = Promise.withResolvers<URLSearchParams>();
    const redirect = arrived.promise;
    const server = createServer((req, res) => {
      const q = new URL(req.url ?? "/", "http://localhost").searchParams;
      if (q.get("state") !== state) {
        res.writeHead(404).end(); // not the redirect (a favicon, a stray request)
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(DONE_PAGE);
      arrived.resolve(q);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const timer = setTimeout(() => arrived.resolve(new URLSearchParams()), this.waitMs);
    const onAbort = () => arrived.resolve(new URLSearchParams());
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const redirectUri = `http://localhost:${(server.address() as AddressInfo).port}`;
      const query = new URLSearchParams({
        client_id: this.clientId,
        response_type: "code",
        redirect_uri: redirectUri,
        scope: this.scope(true),
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
      await this.open(`${this.authority}/authorize?${query}`);
      const q = await redirect;
      if (signal?.aborted) throw signal.reason ?? new DOMException("aborted", "AbortError");
      const code = q.get("code");
      if (!code) {
        // an empty answer is the wait that ran out; a redirect carries our state
        const silent = q.has("state") ? "" : "no answer from the browser in time";
        signedOut(q.get("error_description") ?? silent);
      }
      const result = await this.form(`${this.authority}/token`, {
        grant_type: "authorization_code",
        client_id: this.clientId,
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        scope: this.scope(),
      });
      const name = idClaims(result.id_token).preferred_username || "";
      await this.keep(result, name);
      return name;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      server.close();
      server.closeAllConnections();
    }
  }

  /** Retired: no token, not even one held or a refresh that ends after the swap. */
  private live(): void {
    if (this.retired) signedOut("the mailbox changed");
  }

  async token(): Promise<string> {
    await this.load();
    this.live();
    const c = this.cache;
    if (c && c.expires_at - 60 > Date.now() / 1000) return c.access_token;
    if (!c?.refresh_token) signedOut();
    const result = await this.form(`${this.authority}/token`, {
      grant_type: "refresh_token",
      client_id: this.clientId,
      refresh_token: c.refresh_token,
      scope: this.scope(),
    });
    const access = await this.keep(result);
    this.live();
    return access;
  }
}

/** The claims of an id token (not verified: it only names who signed in). */
function idClaims(idToken: unknown): { preferred_username?: string } {
  if (typeof idToken !== "string") return {};
  try {
    return JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf-8"));
  } catch {
    return {};
  }
}
