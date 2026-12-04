/** A reversible sealer that is not the identity (a sealed token is never the token itself) and spawns nothing. */
const xor = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a));

export const SEALER = { seal: async (b: Buffer) => xor(b), unseal: async (b: Buffer) => xor(b) };
