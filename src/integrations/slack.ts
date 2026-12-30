/**
 * Slack, one way: a note posted to a channel through an incoming webhook, the URL Slack gives
 * for one channel when an app with incoming webhooks is added to a workspace. Nothing is read
 * back. The URL is the secret (whoever holds it can post to that channel): it is kept in the
 * harness's home and never echoed.
 */
import {
  errorText,
  InvalidValueError,
  isOSError,
  networkFailureText,
  OperatingSystemError,
} from "../std/compat.ts";

const PREFIX = "https://hooks.slack.com/services/";

/**
 * `url` when it is a Slack incoming webhook; ValueError otherwise (a typo, or another
 * site: what is posted is a summary of the owner's mail or of the repo).
 */
export function check(url: string): string {
  if (!url.startsWith(PREFIX)) {
    throw new InvalidValueError(`not a Slack incoming webhook (those start with ${PREFIX})`);
  }
  return url;
}

/**
 * `text` as one message. OSError says why it did not arrive, in Slack's words when Slack
 * answered (`no_service`, `channel_not_found`).
 */
export async function post(
  url: string,
  text: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  // & < > are Slack's control characters: escaped, a mail cannot mention the whole channel
  // (<!channel>) nor show a link as another.
  const body = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  let res: Response;
  try {
    res = await fetchFn(check(url), {
      method: "POST",
      body: JSON.stringify({ text: body }),
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    if (e instanceof InvalidValueError) throw e;
    // The URL is the secret: a network error is reported without it.
    throw new OperatingSystemError(`Slack unreachable: ${networkFailureText(e)}`);
  }
  const said = (await res.text()).trim().slice(0, 200);
  if (!res.ok) throw new OperatingSystemError(`Slack answered ${res.status} ${said}`.trim());
}

/** What posts to a channel: `post`, or a stand-in (tests). */
export type Post = (url: string, text: string) => Promise<void>;

/**
 * `text` to the channel at `url`. A post that did not arrive (OSError, or a ValueError for a URL
 * that is no webhook) is handed to `failed` with its reason, not thrown; anything else is a bug.
 */
export async function deliver(
  send: Post,
  url: string,
  text: string,
  failed: (why: string) => void,
): Promise<void> {
  try {
    await send(url, text);
  } catch (e) {
    if (!(isOSError(e) || e instanceof InvalidValueError)) throw e;
    failed(errorText(e));
  }
}

/**
 * `url`, once a test message has reached it: a wrong URL is said when it is typed, not at the
 * first report. Throws what `check` and the post throw.
 */
export async function connect(send: Post, url: string, hello: string): Promise<string> {
  await send(check(url), hello);
  return url;
}
