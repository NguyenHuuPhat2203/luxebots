/**
 * The inbox's mailboxes: `MailboxConfig` is the settings of one, `Mailboxes` the registry of them: which
 * there are (at most one of each kind, the mock alone), how each is signed in to and read from,
 * and whose mail it is. `Mailboxes` holds the `mailboxes` object
 * of inbox.json and changes it in place, because the inbox's config and its agent share it; it
 * saves nothing and keeps no mail: the inbox does, for what `set` and `remove` say is forgotten.
 *
 * The sign-ins, one per real mailbox, are `outlook.oauth` and `gmail.oauth` in the home's `Secrets`.
 */
import path from "node:path";
import type { Secrets } from "../core/secrets.ts";
import type { MailboxKind } from "../core/wire.ts";
import { GoogleAuth, googleGet } from "./google.ts";
import { GraphAuth, graphGet } from "./microsoft_graph.ts";
import type { OAuth } from "./oauth.ts";
import { GmailSource, InboxError, type MailSource, MockSource, OutlookSource } from "./source.ts";

/** The order of mailboxes everywhere: fetch, status, calendar. */
export const KINDS: readonly MailboxKind[] = ["outlook", "gmail", "mock"];
/** How a mailbox is named to the human and to the model. */
export const MAILBOX_LABEL: Record<MailboxKind, string> = {
  outlook: "Outlook",
  gmail: "Gmail",
  mock: "mock",
};

/** The kinds that sign in to a service. */
export type RealMailboxKind = "outlook" | "gmail";

/**
 * One mailbox as inbox.json keeps it: Outlook uses `client_id` and `tenant_id`, Gmail `client_id`
 * (its client secret is `gmail.client_secret` of the `Secrets`), the mock only `owner`. `owner`: the address that signed in; whether a mail
 * is theirs to answer.
 */
export interface MailboxConfig {
  clientId: string;
  tenantId: string;
  owner: string;
}

/** Builds the owner's sign-in to a mailbox over the store that keeps its tokens. */
export type SignInFactory = (
  kind: RealMailboxKind,
  secrets: Secrets,
  config: MailboxConfig,
) => OAuth;

/** What differs between the real mailboxes: how the owner signs in, what a signed-in one is read from, and whether Outlook's MCP server reads it too. */
const REAL: Record<
  RealMailboxKind,
  {
    signIn: (secrets: Secrets, config: MailboxConfig) => OAuth;
    source: (auth: OAuth) => MailSource;
    mcp: boolean;
  }
> = {
  outlook: {
    signIn: (secrets, config) => new GraphAuth(secrets, config.clientId, config.tenantId),
    source: (auth) => new OutlookSource(async (url) => graphGet(url, await auth.token())),
    mcp: true,
  },
  gmail: {
    signIn: (secrets, config) => new GoogleAuth(secrets, config.clientId),
    source: (auth) => new GmailSource(async (url) => googleGet(url, await auth.token())),
    mcp: false,
  },
};

/** Whether `kind`'s mail and meetings can be read through the MCP server of inbox.json (`mcp`). */
export const readsThroughMcp = (kind: MailboxKind): boolean => kind !== "mock" && REAL[kind].mcp;

const signInTo: SignInFactory = (kind, secrets, config) => REAL[kind].signIn(secrets, config);

export class Mailboxes {
  private readonly configs: Partial<Record<MailboxKind, MailboxConfig>>;
  private readonly root: string;
  private readonly secrets: Secrets;
  private readonly sources: Partial<Record<MailboxKind, MailSource>>;
  private readonly makeAuth: SignInFactory;
  /** each real mailbox's sign-in, kept: each use of it reads its token cache from the store */
  private readonly auths: Partial<Record<MailboxKind, OAuth>> = {};

  /** `configs`: the object of inbox.json, never replaced. `sources`, `makeAuth`: tests replace them. */
  constructor(
    configs: Partial<Record<MailboxKind, MailboxConfig>>,
    root: string,
    secrets: Secrets,
    sources: Partial<Record<MailboxKind, MailSource>> = {},
    makeAuth: SignInFactory = signInTo,
  ) {
    this.configs = configs;
    this.root = root;
    this.secrets = secrets;
    this.sources = sources;
    this.makeAuth = makeAuth;
    for (const kind of this.kinds()) this.dial(kind);
  }

  /** The kinds set up, in the order of `KINDS`. */
  kinds(): MailboxKind[] {
    return KINDS.filter((k) => this.configs[k]);
  }

  /** More than one mailbox: the mails and meetings name theirs. */
  many(): boolean {
    return this.kinds().length > 1;
  }

  /** The real mailboxes set up. */
  real(): RealMailboxKind[] {
    return this.kinds().filter((k): k is RealMailboxKind => k !== "mock");
  }

  has(kind: MailboxKind): boolean {
    return Boolean(this.configs[kind]);
  }

  owner(kind: MailboxKind): string {
    return this.configs[kind]?.owner ?? "";
  }

  /** Whose mail it is, as the model reads it: one address, or each with its mailbox. */
  owners(): string {
    const kinds = this.kinds();
    if (kinds.length === 1) return this.owner(kinds[0] as MailboxKind) || "unknown";
    const known = kinds.filter((k) => this.owner(k));
    return known.map((k) => `${this.owner(k)} (${MAILBOX_LABEL[k]})`).join(", ") || "unknown";
  }

  private dial(kind: MailboxKind): void {
    const config = this.configs[kind];
    if (config && kind !== "mock") {
      this.auths[kind] = this.makeAuth(kind, this.secrets, config);
    }
  }

  /** What a configured mailbox is read from. */
  source(kind: MailboxKind): MailSource {
    const given = this.sources[kind];
    if (given) return given;
    if (kind === "mock") return new MockSource(path.join(this.root, "inbox-mock"));
    const auth = this.auths[kind];
    if (!auth) throw new InboxError(`no ${MAILBOX_LABEL[kind]} mailbox`);
    return REAL[kind].source(auth);
  }

  private drop(kind: MailboxKind): void {
    this.auths[kind]?.retire(); // its token is not for the next one
    delete this.auths[kind];
    delete this.configs[kind];
  }

  /**
   * Sets or replaces a mailbox. The mock stands alone: it takes the real ones away, and they
   * take it. Returns the kinds whose mail and cursor the caller forgets.
   */
  set(kind: MailboxKind, config: MailboxConfig): MailboxKind[] {
    const gone: MailboxKind[] = [
      kind,
      ...(kind === "mock" ? (["outlook", "gmail"] as const) : ["mock" as const]),
    ];
    for (const k of gone) this.drop(k);
    this.configs[kind] = config;
    this.dial(kind);
    return gone;
  }

  /** Removes a mailbox and its sign-in. Returns the kinds whose mail the caller forgets. */
  remove(kind: MailboxKind): MailboxKind[] {
    this.drop(kind);
    return [kind];
  }

  /**
   * Signs in to a real mailbox (the browser opens): who signed in, and with which provider.
   * null: the mailbox was replaced or removed while the owner was in the browser, and nothing
   * is kept.
   */
  async signIn(kind: RealMailboxKind): Promise<{ who: string; provider: string } | null> {
    const auth = this.auths[kind];
    const config = this.configs[kind];
    if (!auth || !config) throw new InboxError(`no ${MAILBOX_LABEL[kind]} mailbox`);
    const who = await auth.login();
    if (auth !== this.auths[kind]) return null;
    config.owner = who;
    return { who, provider: auth.provider };
  }
}
