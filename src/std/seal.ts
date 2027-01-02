import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { windowsPowershell } from "./proc.ts";

const DPAPI_SCRIPT_HEAD: string =
  "Add-Type -AssemblyName System.Security;" +
  "$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());" +
  "$s=[Security.Cryptography.DataProtectionScope]::CurrentUser;";
const DPAPI_SCRIPT_TAIL: string = "[Console]::Out.Write([Convert]::ToBase64String($o))";
const DPAPI_UNPROTECT_SCRIPT: string = `${DPAPI_SCRIPT_HEAD}$o=[Security.Cryptography.ProtectedData]::Unprotect($b,$null,$s);${DPAPI_SCRIPT_TAIL}`;
const DPAPI_PROTECT_SCRIPT: string = `${DPAPI_SCRIPT_HEAD}$o=[Security.Cryptography.ProtectedData]::Protect($b,$null,$s);${DPAPI_SCRIPT_TAIL}`;

const DPAPI_TIMEOUT_MS: number = 30_000;
const KEY_ID_BYTES: number = 16;
const KEY_ID_PATTERN: RegExp = /^[0-9a-f]{32}$/;
const OWNER_ONLY_FOLDER_MODE: number = 0o700;
const OWNER_ONLY_FILE_MODE: number = 0o600;

export const KEYS_FOLDER_VARIABLE: string = "LUXEBOTS_KEYS";

export type Unseal = (blob: Buffer) => Promise<Buffer>;

export interface KeyKeeper {
  seal(key: Buffer): Promise<Buffer>;
  unseal(sealed: Buffer): Promise<Buffer>;
}

function throughDpapi(script: string, input: Buffer): Promise<Buffer> {
  const { promise, resolve, reject } = Promise.withResolvers<Buffer>();
  const child = execFile(
    windowsPowershell(),
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { windowsHide: true, encoding: "utf-8", timeout: DPAPI_TIMEOUT_MS },
    (error, stdout, stderr): void => {
      const said: string = stderr.trim().split(/\r?\n/, 1)[0];
      if (error) reject(new Error(said || `powershell ended with code ${child.exitCode}`));
      else resolve(Buffer.from(stdout.trim(), "base64"));
    },
  );
  child.stdin?.end(input.toString("base64"));
  return promise;
}

export const unseal: Unseal = async (blob: Buffer): Promise<Buffer> =>
  process.platform === "win32" ? throughDpapi(DPAPI_UNPROTECT_SCRIPT, blob) : blob;

const windowsAccountKeeper: KeyKeeper = {
  seal: (key: Buffer): Promise<Buffer> => throughDpapi(DPAPI_PROTECT_SCRIPT, key),
  unseal: (sealed: Buffer): Promise<Buffer> => throughDpapi(DPAPI_UNPROTECT_SCRIPT, sealed),
};

export function folderKeyKeeper(folder: string): KeyKeeper {
  return {
    seal: async (key: Buffer): Promise<Buffer> => {
      const id: string = randomBytes(KEY_ID_BYTES).toString("hex");
      mkdirSync(folder, { recursive: true, mode: OWNER_ONLY_FOLDER_MODE });
      writeFileSync(path.join(folder, id), key, { flag: "wx", mode: OWNER_ONLY_FILE_MODE });
      return Buffer.from(id, "utf-8");
    },
    unseal: async (sealed: Buffer): Promise<Buffer> => {
      const id: string = sealed.toString("utf-8");
      if (!KEY_ID_PATTERN.test(id)) throw new Error("it names no key of this machine");
      return readFileSync(path.join(folder, id));
    },
  };
}

export function accountKeyKeeper(environment: NodeJS.ProcessEnv = process.env): KeyKeeper {
  const folder: string | undefined = environment[KEYS_FOLDER_VARIABLE];
  if (folder) return folderKeyKeeper(folder);
  if (process.platform === "win32") return windowsAccountKeeper;
  return folderKeyKeeper(path.join(homedir(), ".config", "luxebots", "keys"));
}
