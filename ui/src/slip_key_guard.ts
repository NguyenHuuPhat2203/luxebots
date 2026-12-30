export type SlipKeys = { id: string; at: number; keyed: string };
export const NO_KEY_GUARD: SlipKeys = { id: "", at: 0, keyed: "" };

export const seeSlip = (keys: SlipKeys, id: string, now: number): SlipKeys =>
  keys.id === id ? keys : { ...keys, id, at: now };

export const canAnswer = (keys: SlipKeys): boolean => keys.id !== "" && keys.keyed !== keys.id;

export const claimAnswer = (keys: SlipKeys): SlipKeys => ({ ...keys, keyed: keys.id });

export const releaseAnswer = (keys: SlipKeys, id: string): SlipKeys =>
  keys.keyed === id ? { ...keys, keyed: "" } : keys;
