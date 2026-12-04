import type { Unseal } from "../../src/std/seal.ts";

/** What an older luxebots sealed its values with, as a migration test lays them out: reversible, never the identity, and it spawns nothing. */
const xor = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a));

/** `text` as an older luxebots kept it sealed. */
export const sealedBy = (text: string): Buffer => xor(Buffer.from(text, "utf-8"));

/** What reads those back (`migrateSecrets`' `unseal`). */
export const UNSEAL: Unseal = async (blob) => xor(blob);
