import type { Secrets } from "../core/secrets.ts";
import type { Json } from "../std/compat.ts";
import { bearerGet, idClaims, OAuth, type OAuthOptions, type TokenReply } from "./oauth.ts";

export const GRAPH_API: string = "https://graph.microsoft.com/v1.0";

const MAIL_SCOPES: readonly string[] = ["openid", "profile", "offline_access", "Mail.Read"];
const TOKEN_SCOPE: string = MAIL_SCOPES.join(" ");
const CONSENT_SCOPE: string = [...MAIL_SCOPES, "Calendars.Read"].join(" ");

export class GraphError extends Error {
  override name: string = "GraphError";
}

export interface GraphPage<T> {
  value?: T[];
  "@odata.deltaLink"?: string;
  "@odata.nextLink"?: string;
}

export async function graphGet(url: string, token: string): Promise<Json> {
  const response: Response = await bearerGet(url, token, {
    Prefer: 'outlook.body-content-type="text", odata.maxpagesize=50',
  });
  if (response.status === 401) {
    throw new GraphError("Microsoft no longer accepts the sign-in: /inbox login outlook");
  }
  if (!response.ok) throw new GraphError(`Microsoft Graph answered HTTP ${response.status}`);
  return (await response.json()) as Json;
}

export class GraphAuth extends OAuth {
  readonly provider: string = "Microsoft";
  protected readonly command: string = "outlook";
  protected readonly redirectHost: string = "localhost";
  protected readonly authorizeUrl: string;
  protected readonly tokenUrl: string;
  protected readonly clientId: string;

  constructor(secrets: Secrets, clientId: string, tenantId: string, options?: OAuthOptions) {
    super(secrets, "outlook.oauth", options);
    this.clientId = clientId;
    const authority: string = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0`;
    this.authorizeUrl = `${authority}/authorize`;
    this.tokenUrl = `${authority}/token`;
  }

  protected errorFor(message: string): Error {
    return new GraphError(message);
  }

  protected authorizeParameters(): Record<string, string> {
    return { scope: CONSENT_SCOPE };
  }

  protected tokenParameters(): Record<string, string> {
    return { client_id: this.clientId, scope: TOKEN_SCOPE };
  }

  protected accountName(reply: TokenReply): string {
    return idClaims(reply.id_token).preferred_username || "";
  }
}
