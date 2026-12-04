/**
 * Reads back what an older luxebots sealed for this OS user: DPAPI (CurrentUser) through
 * PowerShell on Windows; elsewhere the bytes as they are. Nothing seals any more (credentials
 * are kept plain in `<home>/secrets.json`): this stays only as long as `core/secrets_migration.ts`
 * needs `unseal` to move the old sealed values into that file.
 */
import { execFile } from "node:child_process";

const DPAPI =
  "Add-Type -AssemblyName System.Security;" +
  "$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());" +
  "$s=[Security.Cryptography.DataProtectionScope]::CurrentUser;" +
  "$o=[Security.Cryptography.ProtectedData]::Unprotect($b,$null,$s);" +
  "[Console]::Out.Write([Convert]::ToBase64String($o))";

/** What reads a sealed blob back (a test passes its own). */
export type Unseal = (blob: Buffer) => Promise<Buffer>;

/** DPAPI through PowerShell, CurrentUser scope; the bytes go in and out as base64 on stdio. */
function dpapi(data: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", DPAPI],
      { windowsHide: true, encoding: "utf-8" },
      (err, out) => (err ? reject(err) : resolve(Buffer.from(out.trim(), "base64"))),
    );
    child.stdin?.end(data.toString("base64"));
  });
}

export const unseal: Unseal = async (blob) => (process.platform === "win32" ? dpapi(blob) : blob);
