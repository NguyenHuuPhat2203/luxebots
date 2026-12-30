// What a web page tab may load: pure, no React and no DOM, so node checks it (tests/ui/preview_address.test.ts). In a browser the
// tab frames the app the developer is building, which runs on this machine: an address anywhere else is refused, not framed.
// In the desktop app it is a browser of its own, apart from this page, and any site loads (`anywhere`).

/** An address as typed: the URL to load, or why it is refused. */
export type Address = { ok: true; url: string } | { ok: false; why: string };

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

/** `input` as an address to load: `http://` is added when the scheme is left out (`localhost:5173`), and only `localhost`,
 *  `127.0.0.1` and `[::1]` pass, with any port and path, unless `anywhere`: then every host does, over `https://` when its
 *  scheme is left out. `own` is this page's origin: framing the page itself is refused. */
export function address(input: string, own = "", anywhere = false): Address {
  const typed = input.trim();
  if (typed === "")
    return { ok: false, why: "Type the address of the app, for example localhost:5173." };
  let url: URL;
  try {
    url = new URL(typed.includes("://") ? typed : `http://${typed}`);
    if (anywhere && !typed.includes("://") && url.port === "" && !LOOPBACK.includes(url.hostname))
      url = new URL(`https://${typed}`);
  } catch {
    return { ok: false, why: "That is not an address." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return { ok: false, why: "Only http and https addresses load here." };
  if ((!anywhere && !LOOPBACK.includes(url.hostname)) || url.username !== "" || url.password !== "")
    return {
      ok: false,
      why: "Only an app on this machine loads here: localhost, 127.0.0.1 or [::1].",
    };
  const self =
    anywhere && own !== "" && LOOPBACK.includes(url.hostname) && url.port === new URL(own).port;
  if (url.origin === own || self) return { ok: false, why: "That is this page itself." };
  return { ok: true, url: url.href };
}

/** The address a new page starts at: the one remembered for the repo while it is still accepted, else the one the repo
 *  declares (`[staging] url`), else none (an empty field). */
export function startAddress(
  saved: string | null,
  declared: string | null,
  own = "",
  anywhere = false,
): string {
  for (const a of [saved, declared]) {
    if (a === null) continue;
    const r = address(a, own, anywhere);
    if (r.ok) return r.url;
  }
  return "";
}

/** Where a repo's address is remembered in `localStorage`. */
export const storeKey = (repo: string) => `preview:${repo}`;
