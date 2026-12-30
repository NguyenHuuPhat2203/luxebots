import { execFile } from "node:child_process";

const DPAPI_UNPROTECT_SCRIPT: string =
  "Add-Type -AssemblyName System.Security;" +
  "$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());" +
  "$s=[Security.Cryptography.DataProtectionScope]::CurrentUser;" +
  "$o=[Security.Cryptography.ProtectedData]::Unprotect($b,$null,$s);" +
  "[Console]::Out.Write([Convert]::ToBase64String($o))";

export type Unseal = (blob: Buffer) => Promise<Buffer>;

function unprotectWithDpapi(sealed: Buffer): Promise<Buffer> {
  const { promise, resolve, reject } = Promise.withResolvers<Buffer>();
  const child = execFile(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", DPAPI_UNPROTECT_SCRIPT],
    { windowsHide: true, encoding: "utf-8" },
    (error, stdout): void => {
      if (error) reject(error);
      else resolve(Buffer.from(stdout.trim(), "base64"));
    },
  );
  child.stdin?.end(sealed.toString("base64"));
  return promise;
}

export const unseal: Unseal = async (blob: Buffer): Promise<Buffer> =>
  process.platform === "win32" ? unprotectWithDpapi(blob) : blob;
