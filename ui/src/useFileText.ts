import { useEffect, useState } from "react";
import type { ChannelMsg, CodeFileBody } from "../../src/core/wire.ts";
import { call } from "./api.ts";
import { Loader, touches } from "./changes.ts";

/** Where the server gives a file of the folder `chat` works in: its text (`what` "file"), or a picture's bytes ("picture"). */
export const fileAt = (what: "file" | "picture", chat: string, file: string): string =>
  `/api/code/${what}?chat=${encodeURIComponent(chat)}&file=${encodeURIComponent(file)}`;

/** The text of a file that is only shown, read again when the chat's agent writes; `why`: it could not be read. */
export function useFileText(
  chat: string,
  file: string,
  subscribe: (fn: (m: ChannelMsg) => void) => () => void,
): { text: string | null; why: string } {
  const [text, setText] = useState<string | null>(null);
  const [why, setWhy] = useState("");
  useEffect(() => {
    const l = new Loader<CodeFileBody>(
      async () => {
        const r = await call<CodeFileBody>(fileAt("file", chat, file));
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
