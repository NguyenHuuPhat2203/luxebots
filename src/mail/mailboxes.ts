import path from "node:path";
import type { Secrets } from "../core/secrets.ts";
import type { MailboxKind } from "../core/wire.ts";
import { GoogleAuth, googleGet } from "./google.ts";
import { GraphAuth, graphGet } from "./microsoft_graph.ts";
import type { OAuth } from "./oauth.ts";
import { GmailSource, InboxError, type MailSource, MockSource, OutlookSource } from "./source.ts";

export const MAILBOX_ORDER: readonly MailboxKind[] = ["outlook", "gmail", "mock"];
export const MAILBOX_LABEL: Record<MailboxKind, string> = {
  outlook: "Outlook",
  gmail: "Gmail",
  mock: "mock",
};

export type RealMailboxKind = "outlook" | "gmail";

export interface MailboxConfig {
  clientId: string;
  tenantId: string;
  owner: string;
}

export type MailboxConfigs = Partial<Record<MailboxKind, MailboxConfig>>;

export type SignInFactory = (
  kind: RealMailboxKind,
  secrets: Secrets,
  config: MailboxConfig,
) => OAuth;

interface SharedMailbox {
  readonly isReadThroughMcp: boolean;
  readonly excludes: readonly MailboxKind[];
}

interface SignedInMailbox extends SharedMailbox {
  readonly signIn: (secrets: Secrets, config: MailboxConfig) => OAuth;
  readonly source: (auth: OAuth) => MailSource;
}

interface LocalMailbox extends SharedMailbox {
  readonly signIn: null;
  readonly source: (root: string) => MailSource;
}

const MAILBOXES: Record<RealMailboxKind, SignedInMailbox> & { mock: LocalMailbox } = {
  outlook: {
    signIn: (secrets: Secrets, config: MailboxConfig): OAuth =>
      new GraphAuth(secrets, config.clientId, config.tenantId),
    source: (auth: OAuth): MailSource =>
      new OutlookSource(async (url) => graphGet(url, await auth.token())),
    isReadThroughMcp: true,
    excludes: ["mock"],
  },
  gmail: {
    signIn: (secrets: Secrets, config: MailboxConfig): OAuth =>
      new GoogleAuth(secrets, config.clientId),
    source: (auth: OAuth): MailSource =>
      new GmailSource(async (url) => googleGet(url, await auth.token())),
    isReadThroughMcp: false,
    excludes: ["mock"],
  },
  mock: {
    signIn: null,
    source: (root: string): MailSource => new MockSource(path.join(root, "inbox-mock")),
    isReadThroughMcp: false,
    excludes: ["outlook", "gmail"],
  },
};

export const readsThroughMcp = (kind: MailboxKind): boolean => MAILBOXES[kind].isReadThroughMcp;

function isRealKind(kind: MailboxKind): kind is RealMailboxKind {
  return MAILBOXES[kind].signIn !== null;
}

const signInTo: SignInFactory = (
  kind: RealMailboxKind,
  secrets: Secrets,
  config: MailboxConfig,
): OAuth => MAILBOXES[kind].signIn(secrets, config);

export interface MailboxesOptions {
  readonly root: string;
  readonly secrets: Secrets;
  readonly sources?: Partial<Record<MailboxKind, MailSource>> | undefined;
  readonly signIn?: SignInFactory | undefined;
}

export class Mailboxes {
  private readonly configs: MailboxConfigs = {};
  private readonly root: string;
  private readonly secrets: Secrets;
  private readonly sources: Partial<Record<MailboxKind, MailSource>>;
  private readonly createAuth: SignInFactory;
  private readonly auths: Partial<Record<MailboxKind, OAuth>> = {};

  constructor(configs: MailboxConfigs, options: MailboxesOptions) {
    this.root = options.root;
    this.secrets = options.secrets;
    this.sources = options.sources ?? {};
    this.createAuth = options.signIn ?? signInTo;
    for (const kind of MAILBOX_ORDER) {
      const config: MailboxConfig | undefined = configs[kind];
      if (!config) continue;
      this.configs[kind] = { ...config };
      this.createSignIn(kind);
    }
  }

  snapshot(): MailboxConfigs {
    return structuredClone(this.configs);
  }

  kinds(): MailboxKind[] {
    return MAILBOX_ORDER.filter((kind) => this.configs[kind]);
  }

  hasSeveral(): boolean {
    return this.kinds().length > 1;
  }

  real(): RealMailboxKind[] {
    return this.kinds().filter(isRealKind);
  }

  has(kind: MailboxKind): boolean {
    return Boolean(this.configs[kind]);
  }

  owner(kind: MailboxKind): string {
    return this.configs[kind]?.owner ?? "";
  }

  owners(): string {
    const kinds: MailboxKind[] = this.kinds();
    const [first] = kinds;
    if (first && kinds.length === 1) return this.owner(first) || "unknown";
    return (
      kinds
        .filter((kind) => this.owner(kind))
        .map((kind) => `${this.owner(kind)} (${MAILBOX_LABEL[kind]})`)
        .join(", ") || "unknown"
    );
  }

  private createSignIn(kind: MailboxKind): void {
    const config: MailboxConfig | undefined = this.configs[kind];
    if (config && isRealKind(kind)) {
      this.auths[kind] = this.createAuth(kind, this.secrets, config);
    }
  }

  source(kind: MailboxKind): MailSource {
    const given: MailSource | undefined = this.sources[kind];
    if (given) return given;
    const mailbox: SignedInMailbox | LocalMailbox = MAILBOXES[kind];
    if (mailbox.signIn === null) return mailbox.source(this.root);
    const auth: OAuth | undefined = this.auths[kind];
    if (!auth) throw new InboxError(`no ${MAILBOX_LABEL[kind]} mailbox`);
    return mailbox.source(auth);
  }

  private forget(kind: MailboxKind): void {
    this.auths[kind]?.retire();
    delete this.auths[kind];
    delete this.configs[kind];
  }

  set(kind: MailboxKind, config: MailboxConfig): MailboxKind[] {
    const gone: MailboxKind[] = [kind, ...MAILBOXES[kind].excludes];
    for (const other of gone) this.forget(other);
    this.configs[kind] = config;
    this.createSignIn(kind);
    return gone;
  }

  remove(kind: MailboxKind): MailboxKind[] {
    this.forget(kind);
    return [kind];
  }

  async signIn(kind: RealMailboxKind): Promise<{ who: string; provider: string } | null> {
    const auth: OAuth | undefined = this.auths[kind];
    const config: MailboxConfig | undefined = this.configs[kind];
    if (!auth || !config) throw new InboxError(`no ${MAILBOX_LABEL[kind]} mailbox`);
    const who: string = await auth.login();
    if (auth !== this.auths[kind]) return null;
    config.owner = who;
    return { who, provider: auth.provider };
  }
}
