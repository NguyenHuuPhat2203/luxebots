/**
 * Google, as far as it has nothing to do with mail: the owner's sign-in (authorization code with
 * PKCE in the system browser, the Gmail and Calendar permissions), where the Gmail and Calendar
 * APIs live, the authenticated GET, and what Google refusing looks like. The inbox builds its
 * Gmail source on this module, as it does Outlook's on `graph.ts`; this module never imports it.
 */
import { errorText, type Json, OSError } from "./compat.ts";
import { idClaims, OAuth, type TokenReply } from "./oauth.ts";

export const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
export const CALENDAR = "https://www.googleapis.com/calendar/v3";

const GMAIL_READ = "https://www.googleapis.com/auth/gmail.readonly";
const CALENDAR_READ = "https://www.googleapis.com/auth/calendar.readonly";

/** Google refused, or answered with something that is not an answer. */
export class GoogleError extends Error {
  override name = "GoogleError";
  /** the HTTP status Google answered; 0 when it did not answer */
  readonly status: number;

  constructor(message: string, status = 0) {
    super(message);
    this.status = status;
  }
}

/** One GET of Gmail or Calendar as the signed-in owner. */
export async function googleGet(url: string, token: string): Promise<Json> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    throw new OSError(`<urlopen error ${errorText(e)}>`);
  }
  if (res.status === 401) {
    throw new GoogleError("Google no longer accepts the sign-in: /inbox login gmail", 401);
  }
  if (!res.ok) {
    // Google says what is wrong (an API not enabled, with the link to enable it): pass it on
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    const why = body?.error?.message;
    throw new GoogleError(`Google answered HTTP ${res.status}${why ? `: ${why}` : ""}`, res.status);
  }
  return (await res.json()) as Json;
}

/**
 * Google sign-in as the mailbox owner, in the system browser (authorization code with PKCE to
 * http://127.0.0.1 on a free port). The tokens are kept in `file`, sealed for this user. The
 * OAuth client is the owner's own: `clientId` and `clientSecret` (a desktop client's secret
 * is not a secret, but Google's /token wants it).
 */
export class GoogleAuth extends OAuth {
  protected readonly provider = "Google";
  protected readonly command = "gmail";
  protected readonly redirectHost = "127.0.0.1";
  protected readonly authorizeUrl = "https://accounts.google.com/o/oauth2/v2/auth";
  protected readonly tokenUrl = "https://oauth2.googleapis.com/token";
  protected readonly clientId: string;
  private readonly clientSecret: string;

  constructor(
    file: string,
    clientId: string,
    clientSecret: string,
    http?: typeof fetch,
    open?: (url: string) => Promise<void>,
    waitMs?: number,
  ) {
    super(file, http, open, waitMs);
    this.clientId = clientId;
    this.clientSecret = clientSecret;
  }

  protected fail(message: string): Error {
    return new GoogleError(message);
  }

  protected authorizeParams(): Record<string, string> {
    return {
      scope: ["openid", "email", GMAIL_READ, CALENDAR_READ].join(" "),
      access_type: "offline", // a refresh token
      prompt: "consent", // and one every time, not only the first
    };
  }

  protected tokenParams(): Record<string, string> {
    return { client_id: this.clientId, client_secret: this.clientSecret };
  }

  protected who(reply: TokenReply): string {
    return idClaims(reply.id_token).email || "";
  }

  /** Google lets the owner untick each permission; without Gmail there is nothing to read. */
  protected override accept(reply: TokenReply): void {
    if (!reply.scope?.split(" ").includes(GMAIL_READ)) {
      this.signedOut("Google did not let luxebots read Gmail: sign in again and tick it");
    }
  }
}
