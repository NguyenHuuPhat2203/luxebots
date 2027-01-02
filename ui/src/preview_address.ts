export type Address = { ok: true; url: string } | { ok: false; why: string };

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

const isLoopback = (url: URL): boolean => LOOPBACK.includes(url.hostname);

function parsedAddress(typed: string, anywhere: boolean): URL | null {
  const hasScheme = typed.includes("://");
  try {
    const url = new URL(hasScheme ? typed : `http://${typed}`);
    const needsHttps = anywhere && !hasScheme && url.port === "" && !isLoopback(url);
    return needsHttps ? new URL(`https://${typed}`) : url;
  } catch {
    return null;
  }
}

function refusalOf(url: URL, own: string, anywhere: boolean): string | null {
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return "Only http and https addresses load here.";
  if ((!anywhere && !isLoopback(url)) || url.username !== "" || url.password !== "")
    return "Only an app on this machine loads here: localhost, 127.0.0.1 or [::1].";
  const isSamePort = anywhere && own !== "" && isLoopback(url) && url.port === new URL(own).port;
  return url.origin === own || isSamePort ? "That is this page itself." : null;
}

export function address(input: string, own: string = "", anywhere: boolean = false): Address {
  const typed = input.trim();
  if (typed === "")
    return { ok: false, why: "Type the address of the app, for example localhost:5173." };
  const url = parsedAddress(typed, anywhere);
  if (!url) return { ok: false, why: "That is not an address." };
  const why = refusalOf(url, own, anywhere);
  return why ? { ok: false, why } : { ok: true, url: url.href };
}

export function startAddress(
  saved: string | null,
  declared: string | null,
  own: string = "",
  anywhere: boolean = false,
): string {
  for (const candidate of [saved, declared]) {
    if (candidate === null) continue;
    const result = address(candidate, own, anywhere);
    if (result.ok) return result.url;
  }
  return "";
}

export const storeKey = (repo: string): string => `preview:${repo}`;
