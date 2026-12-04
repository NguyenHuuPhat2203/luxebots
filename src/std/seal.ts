/**
 * A secret kept so that only this OS user reads it back: DPAPI (CurrentUser) through PowerShell
 * on Windows; elsewhere the bytes as they are, and the file mode protects them.
 */
import { execFile } from "node:child_process";

const DPAPI =
  "Add-Type -AssemblyName System.Security;" +
  "$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());" +
  "$s=[Security.Cryptography.DataProtectionScope]::CurrentUser;" +
  "$o=[Security.Cryptography.ProtectedData]::#(#b,$null,$s);" +
  "[Console]::Out.Write([Convert]::ToBase64String($o))";

/** DPAPI through PowerShell, CurrentUser scope; the bytes go in and out as base64 on stdio. */
function dpapi(op: "Protect" | "Unprotect", data: Buffer): Promise<Buffer> {
  const script = DPAPI.replace("#(#b", `${op}($b`);
  return new Promise((resolve, reject) => {
    const child = execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, encoding: "utf-8" },
      (err, out) => (err ? reject(err) : resolve(Buffer.from(out.trim(), "base64"))),
    );
    child.stdin?.end(data.toString("base64"));
  });
}

/** What keeps a secret and gives it back: `seal`, then `unseal` of the blob it made. */
export interface Sealer {
  seal(data: Buffer): Promise<Buffer>;
  unseal(blob: Buffer): Promise<Buffer>;
}

export async function seal(data: Buffer): Promise<Buffer> {
  return process.platform === "win32" ? dpapi("Protect", data) : data;
}

export async function unseal(blob: Buffer): Promise<Buffer> {
  return process.platform === "win32" ? dpapi("Unprotect", blob) : blob;
}
