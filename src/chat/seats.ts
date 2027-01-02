import { type Approval, type Effort, Toolkit } from "../core/domain.ts";

export type Seat = "member" | "guest";

export const ASK_ONLY =
  "Ask mode is read-only: switch to Agent mode to start a feature or answer a gate";

const GUEST_ONLY = "read-only here: a feature or a gate's answer is for the owner of this bot";

export const OWNER_ONLY = "a gate is answered by the owner of this bot, in the web UI";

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

const GUEST_RUN = { maxCalls: 20, maxBudgetUsd: 0.5 } as const;

export interface SeatPolicy {
  readonly owns: boolean;
  readonly kit: Toolkit | null;
  readonly confined: boolean;
  readonly held: boolean;
  readonly cheap: boolean;
  readonly run: { readonly maxCalls?: number; readonly maxBudgetUsd?: number };
  readonly memory: "none" | "read" | "write";
  readonly watched: boolean;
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

export const policyOf = (seat: Seat | null): SeatPolicy => SEATS[seat ?? "owner"];

export const CHEAP_RUN: { readonly model: string; readonly effort: Effort } = {
  model: "haiku",
  effort: "low",
};

export function modelFor(
  seat: Seat | null,
  wanted: { model: string; effort: Effort },
): { model: string; effort: Effort } {
  return policyOf(seat).cheap ? CHEAP_RUN : wanted;
}

export function modeFor(mode: Approval, seat: Seat | null, trusted: boolean): Approval {
  return mode === "yolo" && (policyOf(seat).held || !trusted) ? "exec" : mode;
}
