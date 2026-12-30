import { useEffect, useState } from "react";
import type { ChannelMessage, CodeFileBody } from "../../src/core/wire.ts";
import { request } from "./api.ts";
import { Loader, touches } from "./change_view.ts";

/** Where the server gives a file of the folder `chat` works in: its text (`what` "file"), or the bytes of a picture or a PDF ("picture"). */
export const fileAt = (what: "file" | "picture", chat: string, file: string): string =>
  `/api/code/${what}?chat=${encodeURIComponent(chat)}&file=${encodeURIComponent(file)}`;

/** What the server says the file is now: its etag, asked without reading the file. */
export async function tagOf(url: string): Promise<string> {
  const stop = new AbortController();
  const r = await fetch(url, { cache: "no-store", signal: stop.signal });
  const why = r.ok ? "" : ((await r.json()) as { error: string }).error;
  stop.abort();
  if (why) throw new Error(why);
  return r.headers.get("etag") ?? "";
}

/** The text of a file that is only shown, read again when the chat's agent writes; `why`: it could not be read. */
export function useFileText(
  chat: string,
  file: string,
  subscribe: (fn: (m: ChannelMessage) => void) => () => void,
): { text: string | null; why: string } {
  const [text, setText] = useState<string | null>(null);
  const [why, setWhy] = useState("");
  useEffect(() => {
    const l = new Loader<CodeFileBody>(
      async () => {
        const r = await request<CodeFileBody>(fileAt("file", chat, file));
        return r.ok ? r.body : { text: null, why: r.error };
      },
      (now) => {
        setWhy(now.why ?? "");
        if (now.text !== null) setText(now.text);
      },
      setWhy,
    );
    l.poke();
    const off = subscribe((m) => {
      if (touches(m, chat)) l.poke();
    });
    return () => {
      off();
      l.stop();
    };
  }, [chat, file, subscribe]);
  return { text, why };
}
