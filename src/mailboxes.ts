/**
 * The inbox's mailboxes: which there are (at most one of each kind, the mock alone), how each
 * is signed in to and read from, and whose mail it is. `Mailboxes` holds the `mailboxes` object
 * of inbox.json and changes it in place, because the inbox's config and its agent share it; it
 * saves nothing and keeps no mail: the inbox does, for what `set` and `remove` say is forgotten.
 *
 * Token files, one per real mailbox, are <home>/outlook.token and <home>/gmail.token.
 */
import path from "node:path";
import { GoogleAuth, googleGet } from "./google.ts";
import { GraphAuth, graphGet } from "./graph.ts";
import { GmailSource, GraphSource, InboxError, type MailSource, MockSource } from "./mailbox.ts";
import type { OAuth } from "./oauth.ts";
import type { MailboxKind } from "./wire.ts";

/** The order of mailboxes everywhere: fetch, status, calendar. */
export const KINDS: readonly MailboxKind[] = ["outlook", "gmail", "mock"];
/** How a mailbox is named to the human and to the model. */
export const LABEL: Record<MailboxKind, string> = {
  outlook: "Outlook",
  gmail: "Gmail",
  mock: "mock",
};

/** The kinds that sign in to a service. */
export type Real = "outlook" | "gmail";

/**
 * One mailbox as inbox.json keeps it: Outlook uses `client_id` and `tenant_id`, Gmail `client_id`
 * and `client_secret`, the mock only `owner`. `owner`: the address that signed in; whether a mail
 * is theirs to answer.
 */
export interface Mailbox {
  client_id: string;
  tenant_id: string;
  client_secret: string;
  owner: string;
}

/** Builds the owner's sign-in to a mailbox over its token file. */
export type SignIn = (kind: Real, file: string, box: Mailbox) => OAuth;

function signInTo(kind: Real, file: string, box: Mailbox): OAuth {
  return kind === "outlook"
    ? new GraphAuth(file, box.client_id, box.tenant_id)
    : new GoogleAuth(file, box.client_id, box.client_secret);
}

export class Mailboxes {
  private readonly boxes: Partial<Record<MailboxKind, Mailbox>>;
  private readonly root: string;
  private readonly sources: Partial<Record<MailboxKind, MailSource>>;
  private readonly makeAuth: SignIn;
  /** each real mailbox's sign-in, kept: each use of it unseals the token file */
  private readonly auths: Partial<Record<MailboxKind, OAuth>> = {};

  /** `boxes`: the object of inbox.json, never replaced. `sources`, `makeAuth`: tests replace them. */
  constructor(
    boxes: Partial<Record<MailboxKind, Mailbox>>,
    root: string,
    sources: Partial<Record<MailboxKind, MailSource>> = {},
    makeAuth: SignIn = signInTo,
  ) {
    this.boxes = boxes;
    this.root = root;
    this.sources = sources;
    this.makeAuth = makeAuth;
    for (const kind of this.kinds()) this.dial(kind);
  }

  /** The kinds set up, in the order of `KINDS`. */
  kinds(): MailboxKind[] {
    return KINDS.filter((k) => this.boxes[k]);
  }

  /** More than one mailbox: the mails and meetings name theirs. */
  many(): boolean {
    return this.kinds().length > 1;
  }

  /** The real mailboxes set up. */
  real(): Real[] {
    return this.kinds().filter((k): k is Real => k !== "mock");
  }

  has(kind: MailboxKind): boolean {
    return Boolean(this.boxes[kind]);
  }

  owner(kind: MailboxKind): string {
    return this.boxes[kind]?.owner ?? "";
  }

  /** Whose mail it is, as the model reads it: one address, or each with its mailbox. */
  owners(): string {
    const kinds = this.kinds();
    if (kinds.length === 1) return this.owner(kinds[0] as MailboxKind) || "unknown";
    const known = kinds.filter((k) => this.owner(k));
    return known.map((k) => `${this.owner(k)} (${LABEL[k]})`).join(", ") || "unknown";
  }

  private dial(kind: MailboxKind): void {
    const box = this.boxes[kind];
    if (box && kind !== "mock") {
      this.auths[kind] = this.makeAuth(kind, path.join(this.root, `${kind}.token`), box);
    }
  }

  /** What a configured mailbox is read from. */
  source(kind: MailboxKind): MailSource {
    const given = this.sources[kind];
    if (given) return given;
    if (kind === "mock") return new MockSource(path.join(this.root, "inbox-mock"));
    const auth = this.auths[kind];
    if (!auth) throw new InboxError(`no ${LABEL[kind]} mailbox`);
    return kind === "outlook"
      ? new GraphSource(async (url) => graphGet(url, await auth.token()))
      : new GmailSource(async (url) => googleGet(url, await auth.token()));
  }

  private drop(kind: MailboxKind): void {
    this.auths[kind]?.retire(); // its token is not for the next one
    delete this.auths[kind];
    delete this.boxes[kind];
  }

  /**
   * Sets or replaces a mailbox. The mock stands alone: it takes the real ones away, and they
   * take it. Returns the kinds whose mail and cursor the caller forgets.
   */
  set(kind: MailboxKind, box: Mailbox): MailboxKind[] {
    const gone: MailboxKind[] = [
      kind,
      ...(kind === "mock" ? (["outlook", "gmail"] as const) : ["mock" as const]),
    ];
    for (const k of gone) this.drop(k);
    this.boxes[kind] = box;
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
  async signIn(kind: Real): Promise<{ who: string; provider: string } | null> {
    const auth = this.auths[kind];
    const box = this.boxes[kind];
    if (!auth || !box) throw new InboxError(`no ${LABEL[kind]} mailbox`);
    const who = await auth.login();
    if (auth !== this.auths[kind]) return null;
    box.owner = who;
    return { who, provider: auth.provider };
  }
}
