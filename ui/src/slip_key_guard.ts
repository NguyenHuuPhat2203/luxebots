export type SlipKeys = { id: string; since: number; keyed: string };
export const NO_KEY_GUARD: SlipKeys = { id: "", since: 0, keyed: "" };

export const seeSlip = (keys: SlipKeys, id: string, now: number): SlipKeys =>
  keys.id === id ? keys : { ...keys, id, since: now };

export const canAnswer = (keys: SlipKeys): boolean => keys.id !== "" && keys.keyed !== keys.id;

export const claimAnswer = (keys: SlipKeys): SlipKeys => ({ ...keys, keyed: keys.id });

export const releaseAnswer = (keys: SlipKeys, id: string): SlipKeys =>
  keys.keyed === id ? { ...keys, keyed: "" } : keys;
