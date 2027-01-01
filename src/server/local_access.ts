import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Secrets } from "../core/secrets.ts";
import { LOCAL_USER, type User } from "../core/users.ts";
import { errorText } from "../std/errors.ts";

export const ACCESS_KEY: string = "local.access_key";
export const KEYLESS_REFUSAL: string =
  "luxebots: this address answers the luxebots app and the programs that send this computer's key. " +
  "For VS Code: copy the key in luxebots (Settings, Keys & tokens) and put it as apiKey in chatLanguageModels.json.";

const KEY_BYTES: number = 32;
const NONCE_BYTES: number = 24;
const NONCE: RegExp = /^[A-Za-z0-9_-]{16,128}$/;
const HELLO_TIMEOUT_MS: number = 3000;

export interface Greeting {
  readonly port: number;
  readonly nonce: string;
}

export interface Asked {
  readonly port: number;
  readonly key: string;
}

function isSame(sent: string, expected: string): boolean {
  const sentBytes: Buffer = Buffer.from(sent);
  const expectedBytes: Buffer = Buffer.from(expected);
  return sentBytes.length === expectedBytes.length && timingSafeEqual(sentBytes, expectedBytes);
}

function proofWith(key: string, { port, nonce }: Greeting): string {
  return createHmac("sha256", key).update(`luxebots hello\n${port}\n${nonce}`).digest("hex");
}

export class LocalAccess {
  readonly key: string;

  constructor(key: string) {
    this.key = key;
  }

  static inStore(secrets: Secrets): LocalAccess {
    const kept: string | null = secrets.get(ACCESS_KEY);
    if (kept !== null) return new LocalAccess(kept);
    const made: string = randomBytes(KEY_BYTES).toString("base64url");
    try {
      secrets.set(ACCESS_KEY, made);
    } catch (error) {
      console.error(`luxebots: this computer's key lasts only for this run: ${errorText(error)}`);
    }
    return new LocalAccess(made);
  }

  userOfKey(sent: string): User | null {
    return isSame(sent, this.key) ? LOCAL_USER : null;
  }

  proofOf(greeting: Greeting): string | null {
    return NONCE.test(greeting.nonce) ? proofWith(this.key, greeting) : null;
  }
}

function proofIn(body: unknown): string {
  const proof: unknown =
    typeof body === "object" && body !== null && "proof" in body ? body.proof : null;
  return typeof proof === "string" ? proof : "";
}

export async function holdsKey({ port, key }: Asked): Promise<boolean> {
  const nonce: string = randomBytes(NONCE_BYTES).toString("base64url");
  const response: Response = await fetch(`http://127.0.0.1:${port}/api/hello?nonce=${nonce}`, {
    signal: AbortSignal.timeout(HELLO_TIMEOUT_MS),
  });
  const body: unknown = await response.json().catch((): null => null);
  return response.ok && isSame(proofIn(body), proofWith(key, { port, nonce }));
}
