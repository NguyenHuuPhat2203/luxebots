import { useEffect, useMemo, useState } from "react";
import type { CodeFileBody } from "../../src/core/wire.ts";
import { projectUrl, request } from "./api.ts";
import { Loader, touches } from "./change_view.ts";
import type { Subscribe } from "./shared.tsx";

export const fileAt = (what: "file" | "picture", chat: string, file: string): string =>
  projectUrl(`/api/code/${what}?chat=${encodeURIComponent(chat)}&file=${encodeURIComponent(file)}`);

export async function tagOf(url: string): Promise<string> {
  const stop = new AbortController();
  const response = await fetch(url, { cache: "no-store", signal: stop.signal });
  const why = response.ok ? "" : ((await response.json()) as { error: string }).error;
  stop.abort();
  if (why) throw new Error(why);
  return response.headers.get("etag") ?? "";
}

export type FileText = { text: string | null; why: string };

export function useFileText(chat: string, file: string, subscribe: Subscribe): FileText {
  const [text, setText] = useState<string | null>(null);
  const [why, setWhy] = useState("");
  useEffect(() => {
    const loader = new Loader<CodeFileBody>(
      async () => {
        const reply = await request<CodeFileBody>(fileAt("file", chat, file));
        return reply.ok ? reply.body : { text: null, why: reply.error };
      },
      (loaded) => {
        setWhy(loaded.why ?? "");
        if (loaded.text !== null) setText(loaded.text);
      },
      setWhy,
    );
    loader.poke();
    const unsubscribe = subscribe((message) => {
      if (touches(message, chat)) loader.poke();
    });
    return () => {
      unsubscribe();
      loader.stop();
    };
  }, [chat, file, subscribe]);
  return useMemo(() => ({ text, why }), [text, why]);
}
