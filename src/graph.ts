/**
 * Microsoft Graph, as far as it has nothing to do with mail: the owner's sign-in (authorization
 * code with PKCE in the system browser, tokens kept sealed by DPAPI) and the authenticated GET.
 * The inbox builds its mail source on these; this module never imports it.
 */
import { errorText, type Json, OSError } from "./compat.ts";
import { idClaims, OAuth, type TokenReply } from "./oauth.ts";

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
    throw new GraphError("Microsoft no longer accepts the sign-in: /inbox login outlook");
  }
  if (!res.ok) throw new GraphError(`Microsoft Graph answered HTTP ${res.status}`);
  return (await res.json()) as Json;
}

/**
 * Microsoft sign-in as the mailbox owner, in the system browser (authorization code with
 * PKCE to http://localhost on a free port). The tokens are kept in `file`, sealed for this
 * user. The app registration is the owner's: `clientId`, `tenantId` (not secrets).
 */
export class GraphAuth extends OAuth {
  static readonly SCOPES = ["Mail.Read"];
  /** asked for at sign-in; the mail works without it */
  static readonly CALENDAR = ["Calendars.Read"];

  protected readonly provider = "Microsoft";
  protected readonly command = "outlook";
  protected readonly redirectHost = "localhost";
  protected readonly authorizeUrl: string;
  protected readonly tokenUrl: string;
  protected readonly clientId: string;

  constructor(
    file: string,
    clientId: string,
    tenantId: string,
    http?: typeof fetch,
    open?: (url: string) => Promise<void>,
    waitMs?: number,
  ) {
    super(file, http, open, waitMs);
    this.clientId = clientId;
    const authority = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0`;
    this.authorizeUrl = `${authority}/authorize`;
    this.tokenUrl = `${authority}/token`;
  }

  protected fail(message: string): Error {
    return new GraphError(message);
  }

  /**
   * What msal sends: `openid profile offline_access Mail.Read` to /token, and the calendar
   * only on /authorize as an extra scope to consent to (declining it must not stop sign-in).
   */
  private scope(consent = false): string {
    const scopes = ["openid", "profile", "offline_access", ...GraphAuth.SCOPES];
    return (consent ? [...scopes, ...GraphAuth.CALENDAR] : scopes).join(" ");
  }

  protected authorizeParams(): Record<string, string> {
    return { scope: this.scope(true) };
  }

  protected tokenParams(): Record<string, string> {
    return { client_id: this.clientId, scope: this.scope() };
  }

  protected who(reply: TokenReply): string {
    return idClaims(reply.id_token).preferred_username || "";
  }
}
