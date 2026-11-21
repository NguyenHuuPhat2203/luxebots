/**
 * Slack, one way: a note posted to a channel through an incoming webhook, the URL Slack gives
 * for one channel when an app with incoming webhooks is added to a workspace. Nothing is read
 * back. The URL is the secret (whoever holds it can post to that channel): it is kept in the
 * harness's home and never echoed.
 */
import { ValueError } from "./compat.ts";

export const PREFIX = "https://hooks.slack.com/services/";

/** Python's `OSError`: why a note did not arrive. */
export class OSError extends Error {
  override name = "OSError";
}

/**
 * `url` when it is a Slack incoming webhook; ValueError otherwise (a typo, or another
 * site: what is posted is a summary of the owner's mail or of the repo).
 */
export function check(url: string): string {
  if (!url.startsWith(PREFIX)) {
    throw new ValueError(`not a Slack incoming webhook (those start with ${PREFIX})`);
  }
  return url;
}

/**
 * `text` as one message. OSError says why it did not arrive, in Slack's words when Slack
 * answered (`no_service`, `channel_not_found`).
 */
export async function post(url: string, text: string): Promise<void> {
  // & < > are Slack's control characters: escaped, a mail cannot mention the whole channel
  // (<!channel>) nor show a link as another.
  const body = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  let res: Response;
  try {
    res = await fetch(check(url), {
      method: "POST",
      body: JSON.stringify({ text: body }),
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    if (e instanceof ValueError) throw e;
    // The URL is the secret: a network error is reported without it.
    const cause = (e as { cause?: { message?: string } }).cause?.message ?? (e as Error).message;
    throw new OSError(`Slack unreachable: ${cause}`);
  }
  const said = (await res.text()).trim().slice(0, 200);
  if (!res.ok) throw new OSError(`Slack answered ${res.status} ${said}`.trim());
}
