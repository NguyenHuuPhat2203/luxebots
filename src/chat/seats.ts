/** Who speaks in a chat and what each seat may do: one policy per seat, so a turn asks the table instead of branching on the seat. */
import { ALIASES, type Approval, type Effort, Toolkit } from "../core/domain.ts";

/**
 * Who speaks in a chat when it is not the owner: `member`, a person the owner allowed, in a
 * chat app (the developer works, reading only inside the repo; what executes and the repo's
 * checks wait for the owner, and so does every change; no mail, no memory written, no gate
 * answered); `guest`, anyone else in a server (read-only, see `GUEST`). Each seat has a
 * conversation of its own in a chat: none goes on from what another wrote.
 */
export type Seat = "member" | "guest";

/** The lobby's and the slash commands' shared answer to a write asked from a read-only editor mode. */
export const ASK_ONLY =
  "Ask mode is read-only: switch to Agent mode to start a feature or answer a gate";

/** What a guest hears when the router takes their words for a feature or a gate's answer. */
const GUEST_ONLY = "read-only here: a feature or a gate's answer is for the owner of this bot";

/** What a member hears when the router takes their words for a gate's answer. */
export const OWNER_ONLY = "a gate is answered by the owner of this bot, in the web UI";

/**
 * What a guest's turn runs with: a stranger, asking in a Discord server's thread that everyone
 * there reads. The read tools only (no edit, no shell), reading only inside the repo and with
 * none of its own settings (`confined`), the usual places of secrets closed to them, a web
 * search but no page opened from this machine, and from the lobby no mail, no memory and no
 * feature.
 */
export const GUEST = new Toolkit(
  [],
  { Edit: [], Write: [], Bash: [], WebFetch: [] },
  {
    readonly: true,
    note:
      "# Who asks\n" +
      "A member of the owner's team asks in a Discord thread, and everyone there reads the" +
      " answer. This turn is read-only: answer from the repo's own files, and from a web search" +
      " for what lies outside it (here no page is opened: say what the results show, with their" +
      " links). Nothing is written, no command runs and no feature starts here; a change is the" +
      " owner's to ask for. Never quote a secret (a key, a token, a password, a private URL)," +
      " even when a file shows one.",
    denied: [
      ".env",
      ".env.*",
      "*.pem",
      "*.key",
      "*.p12",
      "id_rsa*",
      "id_ed25519*",
      ".npmrc",
      ".netrc",
      ".git-credentials",
    ]
      .map((f) => `Read(**/${f})`)
      .concat("Read(**/secrets/**)", "Read(**/.git/**)", "Read(**/.luxebots/**)"),
    confined: true,
  },
);

/** A guest's turn is a stranger's: few calls and little money. */
const GUEST_RUN = { maxCalls: 20, maxBudgetUsd: 0.5 } as const;

/** What a seat's turns are allowed, and run with. */
export interface SeatPolicy {
  /** The owner's own conversation: mail, a gate answered in words, forks, saved skills, the untrusted-repo warning. */
  readonly owns: boolean;
  /** The tools the seat's turns get instead of the chat's (a guest's); null: the chat's. */
  readonly kit: Toolkit | null;
  /** Every agent reads only inside the repo and with none of its own settings. */
  readonly confined: boolean;
  /** What executes waits for the owner, and so does every change. */
  readonly held: boolean;
  /** The cheapest model and effort, whatever anyone picked. */
  readonly cheap: boolean;
  /** Calls and money a turn may spend, on top of the agent's own limits. */
  readonly run: { readonly maxCalls?: number; readonly maxBudgetUsd?: number };
  /** What the developer's memory does for the seat: nothing, recall only, or recall and write. */
  readonly memory: "none" | "read" | "write";
  /** A cheap reviewer watches the developer's turn. */
  readonly watched: boolean;
  /** What the seat hears when its words would start a feature from a read-only turn. */
  readonly askOnly: string;
}

export const SEATS: Readonly<Record<Seat | "owner", SeatPolicy>> = {
  owner: {
    owns: true,
    kit: null,
    confined: false,
    held: false,
    cheap: false,
    run: {},
    memory: "write",
    watched: true,
    askOnly: ASK_ONLY,
  },
  member: {
    owns: false,
    kit: null,
    confined: true,
    held: true,
    cheap: false,
    run: {},
    memory: "read",
    watched: true,
    askOnly: ASK_ONLY,
  },
  guest: {
    owns: false,
    kit: GUEST,
    confined: true,
    held: true,
    cheap: true,
    run: GUEST_RUN,
    memory: "none",
    watched: false,
    askOnly: GUEST_ONLY,
  },
};

/** The policy of `seat` (null: the owner). */
export const policyOf = (seat: Seat | null): SeatPolicy => SEATS[seat ?? "owner"];

/** The model and effort of a cheap seat's turn, and of the inbox's own chat. */
export const CHEAP: { readonly model: string; readonly effort: Effort } = {
  model: ALIASES.haiku,
  effort: "low",
};

/** The model and effort a turn of `seat` runs on: a cheap seat's are always `CHEAP`, whatever `wanted` says. */
export function modelFor(
  seat: Seat | null,
  wanted: { model: string; effort: Effort },
): { model: string; effort: Effort } {
  return policyOf(seat).cheap ? CHEAP : wanted;
}

/** How `mode` is asked of `seat`: never less than `exec` when it is held, or the repo is not trusted. */
export function modeFor(mode: Approval, seat: Seat | null, trusted: boolean): Approval {
  return mode === "yolo" && (policyOf(seat).held || !trusted) ? "exec" : mode;
}
