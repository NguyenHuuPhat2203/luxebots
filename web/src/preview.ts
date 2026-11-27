// What the Preview pane may load: pure, no React and no DOM, so node checks it (tests/web/preview.test.ts). The pane frames
// the app the developer is building, which runs on this machine: an address anywhere else is refused, not framed.

/** An address as typed: the URL to load, or why it is refused. */
export type Address = { ok: true; url: string } | { ok: false; why: string };

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

/** `input` as an address to load: `http://` is added when the scheme is left out (`localhost:5173`), and only `localhost`,
 *  `127.0.0.1` and `[::1]` pass, with any port and path. `own` is this page's origin: framing the page itself is refused. */
export function address(input: string, own = ""): Address {
  const typed = input.trim();
  if (typed === "")
    return { ok: false, why: "Type the address of the app, for example localhost:5173." };
  let url: URL;
  try {
    url = new URL(typed.includes("://") ? typed : `http://${typed}`);
  } catch {
    return { ok: false, why: "That is not an address." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return { ok: false, why: "Only http and https addresses load here." };
  if (!LOOPBACK.includes(url.hostname) || url.username !== "" || url.password !== "")
    return {
      ok: false,
      why: "Only an app on this machine loads here: localhost, 127.0.0.1 or [::1].",
    };
  if (url.origin === own) return { ok: false, why: "That is this page itself." };
  return { ok: true, url: url.href };
}

/** The address the pane opens with: the one remembered for the repo while it is still accepted, else the one the repo
 *  declares (`[staging] url`), else none (an empty field). */
export function startAddress(saved: string | null, declared: string | null, own = ""): string {
  for (const a of [saved, declared]) {
    if (a === null) continue;
    const r = address(a, own);
    if (r.ok) return r.url;
  }
  return "";
}

/** Where a repo's address is remembered in `localStorage`. */
export const storeKey = (repo: string) => `preview:${repo}`;
