/**
 * The owner's sign-in to a mail provider, as far as it is the same for every provider:
 * authorization code with PKCE in the system browser, tokens kept sealed by DPAPI, refreshed
 * when they run short. A provider (`GraphAuth`, `GoogleAuth`) says where, with what, and who.
 */
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { errorText, OSError } from "../std/compat.ts";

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

/** The claims of an id token (not verified: it only names who signed in). */
export function idClaims(idToken: unknown): Record<string, string> {
  if (typeof idToken !== "string") return {};
  try {
    return JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf-8"));
  } catch {
    return {};
  }
}

interface TokenCache {
  access_token: string;
  refresh_token: string;
  /** seconds since the epoch */
  expires_at: number;
  username: string;
}

/** What a provider's /token endpoint answers, as far as it is read. */
export interface TokenReply {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  id_token?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

const DONE_PAGE =
  "<!doctype html><meta charset=utf-8><title>luxebots</title>" +
  "<p>Sign-in is done. You can close this window.</p>";

/** One GET with the owner's token, 30 s at most; a network error is an `OSError`. */
export async function bearerGet(
  url: string,
  token: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  try {
    return await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, ...headers },
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    throw new OSError(`<urlopen error ${errorText(e)}>`);
  }
}

export abstract class OAuth {
  private readonly file: string;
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
    http: typeof fetch = fetch,
    open: (url: string) => Promise<void> = openBrowser,
    waitMs = 300_000,
  ) {
    this.file = file;
    this.http = http;
    this.open = open;
    this.waitMs = waitMs;
  }

  /** "Microsoft", "Google": how the messages (and the inbox's replies) name the provider */
  abstract readonly provider: string;
  /** the `/inbox login <command>` that signs in again */
  protected abstract readonly command: string;
  protected abstract readonly authorizeUrl: string;
  protected abstract readonly tokenUrl: string;
  /** the host the browser comes back to, on a free port of this machine */
  protected abstract readonly redirectHost: string;
  /** the error this provider's sign-in fails with */
  protected abstract fail(message: string): Error;
  /** what /authorize carries besides client, redirect, state and challenge */
  protected abstract authorizeParams(): Record<string, string>;
  /** what every /token call carries (the client, and what it proves of itself) */
  protected abstract tokenParams(): Record<string, string>;
  /** who signed in ("" when the reply did not say) */
  protected abstract who(reply: TokenReply): string;
  /** the client of the authorize call */
  protected abstract readonly clientId: string;

  /** A sign-in that cannot be used: throw `signedOut(why)` before anything is written. */
  protected accept(_reply: TokenReply): void {}

  /** Not signed in (or the provider refused the sign-in): say why, and stop. */
  protected signedOut(why?: string): never {
    throw this.fail(
      `not signed in to ${this.provider}: ${why || `sign in with /inbox login ${this.command}`}`,
    );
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

  private async form(body: Record<string, string>): Promise<TokenReply> {
    let res: Response;
    try {
      res = await this.http(this.tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ ...this.tokenParams(), ...body }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (e) {
      throw new OSError(`<urlopen error ${errorText(e)}>`);
    }
    try {
      return (await res.json()) as TokenReply;
    } catch {
      throw this.fail(`${this.provider} sign-in answered HTTP ${res.status}`);
    }
  }

  /**
   * Remembers a token reply and writes the cache (unless retired); the access token it
   * carries.
   */
  private async keep(result: TokenReply, username = ""): Promise<string> {
    if (!result.access_token) this.signedOut(result.error_description || result.error);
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
      const redirectUri = `http://${this.redirectHost}:${(server.address() as AddressInfo).port}`;
      const query = new URLSearchParams({
        client_id: this.clientId,
        response_type: "code",
        redirect_uri: redirectUri,
        ...this.authorizeParams(),
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
      await this.open(`${this.authorizeUrl}?${query}`);
      const q = await redirect;
      if (signal?.aborted) throw signal.reason ?? new DOMException("aborted", "AbortError");
      const code = q.get("code");
      if (!code) {
        // an empty answer is the wait that ran out; a redirect carries our state
        const silent = q.has("state") ? "" : "no answer from the browser in time";
        this.signedOut(q.get("error_description") || q.get("error") || silent);
      }
      const result = await this.form({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      });
      if (result.access_token) this.accept(result);
      const name = this.who(result);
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
    if (this.retired) this.signedOut("the mailbox changed");
  }

  async token(): Promise<string> {
    await this.load();
    this.live();
    const c = this.cache;
    if (c && c.expires_at - 60 > Date.now() / 1000) return c.access_token;
    if (!c?.refresh_token) this.signedOut();
    const result = await this.form({
      grant_type: "refresh_token",
      refresh_token: c.refresh_token,
    });
    const access = await this.keep(result);
    this.live();
    return access;
  }
}
