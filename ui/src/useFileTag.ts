import { useEffect, useState } from "react";
import type { ChannelMessage } from "../../src/core/wire.ts";
import { Loader, touches } from "./change_view.ts";
import { fileAt, tagOf } from "./useFileText.ts";

export type FileTagOptions = {
  chat: string;
  file: string;
  subscribe: (listener: (message: ChannelMessage) => void) => () => void;
};

export type FileTag = { tag: string | null; why: string };

export function useFileTag({ chat, file, subscribe }: FileTagOptions): FileTag {
  const [tag, setTag] = useState<string | null>(null);
  const [why, setWhy] = useState("");
  useEffect(() => {
    const loader = new Loader<string>(
      () => tagOf(fileAt("picture", chat, file)),
      (latest: string): void => {
        setWhy("");
        setTag(latest);
      },
      setWhy,
    );
    loader.poke();
    const unsubscribe = subscribe((message: ChannelMessage): void => {
      if (touches(message, chat)) loader.poke();
    });
    return (): void => {
      unsubscribe();
      loader.stop();
    };
  }, [chat, file, subscribe]);
  return { tag, why };
}
