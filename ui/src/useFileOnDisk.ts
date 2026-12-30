import { useEffect, useRef, useState } from "react";
import type { ChannelMessage, CodeFileBody } from "../../src/core/wire.ts";
import { request } from "./api.ts";
import { Loader, touches } from "./change_view.ts";
import { fileAt } from "./useFileText.ts";

export type OnDisk = { text: string; hash: string };

export type FileOnDisk = {
  disk: OnDisk | null;
  setDisk: (disk: OnDisk) => void;
  refusal: string;
  setRefusal: (refusal: string) => void;
  reload: () => void;
};

type FileOnDiskArguments = {
  chat: string;
  file: string;
  subscribe: (listener: (message: ChannelMessage) => void) => () => void;
};

export function useFileOnDisk({ chat, file, subscribe }: FileOnDiskArguments): FileOnDisk {
  const [disk, setDisk] = useState<OnDisk | null>(null);
  const [refusal, setRefusal] = useState("");
  const loader = useRef<Loader<CodeFileBody> | null>(null);
  useEffect((): (() => void) => {
    const fresh = new Loader<CodeFileBody>(
      async (): Promise<CodeFileBody> => {
        const reply = await request<CodeFileBody>(fileAt("file", chat, file));
        return reply.ok ? reply.body : { text: null, why: reply.error };
      },
      (body: CodeFileBody): void => {
        setRefusal(body.why ?? "");
        if (body.text !== null) setDisk(body);
      },
      setRefusal,
    );
    loader.current = fresh;
    fresh.poke();
    const unsubscribe = subscribe((message: ChannelMessage): void => {
      if (touches(message, chat)) fresh.poke();
    });
    return (): void => {
      unsubscribe();
      fresh.stop();
    };
  }, [chat, file, subscribe]);
  return { disk, setDisk, refusal, setRefusal, reload: (): void => loader.current?.poke() };
}
