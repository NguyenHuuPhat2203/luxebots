// What the composer's keys know of the tool call that waits in the open chat: pure, no React, so node checks it
// (tests/ui/slip_key_guard.test.ts). `useSlipKeys.ts` holds it in a ref. The key decisions themselves (which key means what,
// the half second guard) are `composerKey` in `compose.ts`; this keeps when the slip came up and that one answer is out.

/** `id`: the tool slip in front (`slipId`), "" when none. `at`: when it came up (ms). `keyed`: the slip a key answered
 *  and the server has not yet taken or refused. */
export type SlipKeys = { id: string; at: number; keyed: string };
export const NO_KEY_GUARD: SlipKeys = { id: "", at: 0, keyed: "" };

/** The slip in front is `id` (or none, ""): a new one starts its half second now. */
export const seeSlip = (s: SlipKeys, id: string, now: number): SlipKeys =>
  s.id === id ? s : { ...s, id, at: now };

/** Whether a key may answer the slip in front: there is one, and no key answered it yet. */
export const canAnswer = (s: SlipKeys) => s.id !== "" && s.keyed !== s.id;

/** A key answers the slip in front: a second key waits for the server's word. */
export const claimAnswer = (s: SlipKeys): SlipKeys => ({ ...s, keyed: s.id });

/** The server refused the answer of `id`: a key may try again (a slip that has changed since is left alone). */
export const releaseAnswer = (s: SlipKeys, id: string): SlipKeys =>
  s.keyed === id ? { ...s, keyed: "" } : s;
