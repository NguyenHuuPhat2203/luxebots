import type { Unseal } from "../../src/std/seal.ts";

const SEAL_MASK: number = 0x5a;

const xor = (bytes: Buffer): Buffer => Buffer.from(bytes.map((byte) => byte ^ SEAL_MASK));

export const sealedBy = (text: string): Buffer => xor(Buffer.from(text, "utf-8"));

export const UNSEAL: Unseal = async (blob: Buffer) => xor(blob);
