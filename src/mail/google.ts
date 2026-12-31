import type { Secrets } from "../core/secrets.ts";
import type { Json } from "../std/values.ts";
import { isRecord } from "../std/values.ts";
import { bearerGet, idClaims, OAuth, type OAuthOptions, type TokenReply } from "./oauth.ts";

export const GMAIL_API: string = "https://gmail.googleapis.com/gmail/v1/users/me";
export const CALENDAR_API: string = "https://www.googleapis.com/calendar/v3";

const GMAIL_READ_SCOPE: string = "https://www.googleapis.com/auth/gmail.readonly";
const CALENDAR_READ_SCOPE: string = "https://www.googleapis.com/auth/calendar.readonly";
const ASK_REFRESH_TOKEN: Readonly<Record<string, string>> = { access_type: "offline" };
const ASK_REFRESH_TOKEN_EVERY_TIME: Readonly<Record<string, string>> = { prompt: "consent" };

export class GoogleError extends Error {
  override name: string = "GoogleError";
  readonly status: number;

  constructor(message: string, status: number = 0) {
    super(message);
    this.status = status;
  }
}

async function googleReason(response: Response): Promise<string> {
  const body: unknown = await response.json().catch((): null => null);
  const error: unknown = isRecord(body) ? body.error : undefined;
  return isRecord(error) && typeof error.message === "string" ? error.message : "";
}

export async function googleGet(url: string, token: string): Promise<Json> {
  const response: Response = await bearerGet(url, token);
  if (response.status === 401) {
    throw new GoogleError("Google no longer accepts the sign-in: /inbox login gmail", 401);
  }
  if (!response.ok) {
    const why: string = await googleReason(response);
    throw new GoogleError(
      `Google answered HTTP ${response.status}${why ? `: ${why}` : ""}`,
      response.status,
    );
  }
  return (await response.json()) as Json;
}

export class GoogleAuth extends OAuth {
  readonly provider: string = "Google";
  protected readonly command: string = "gmail";
  protected readonly redirectHost: string = "127.0.0.1";
  protected readonly authorizeUrl: string = "https://accounts.google.com/o/oauth2/v2/auth";
  protected readonly tokenUrl: string = "https://oauth2.googleapis.com/token";
  protected override readonly revokeUrl: string = "https://oauth2.googleapis.com/revoke";
  protected readonly clientId: string;

  constructor(secrets: Secrets, clientId: string, options?: OAuthOptions) {
    super(secrets, "gmail.oauth", options);
    this.clientId = clientId;
  }

  protected errorFor(message: string): Error {
    return new GoogleError(message);
  }

  protected authorizeParameters(): Record<string, string> {
    return {
      scope: ["openid", "email", GMAIL_READ_SCOPE, CALENDAR_READ_SCOPE].join(" "),
      ...ASK_REFRESH_TOKEN,
      ...ASK_REFRESH_TOKEN_EVERY_TIME,
    };
  }

  protected tokenParameters(): Record<string, string> {
    return {
      client_id: this.clientId,
      client_secret: this.secrets.get("gmail.client_secret") ?? "",
    };
  }

  protected accountName(reply: TokenReply): string {
    return idClaims(reply.id_token).email || "";
  }

  protected override accept(reply: TokenReply): void {
    if (!reply.scope?.split(" ").includes(GMAIL_READ_SCOPE)) {
      this.signedOut("Google did not let luxebots read Gmail: sign in again and tick it");
    }
  }
}
