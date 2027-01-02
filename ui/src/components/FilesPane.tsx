import { type ReactNode, useEffect, useRef, useState } from "react";
import type { ChannelMessage, CodeBody } from "../../../src/core/wire.ts";
import { request } from "../api.ts";
import { Loader, touches } from "../change_view.ts";
import { FileTree, type FilesProps } from "./FileTree.tsx";
import "../styles/files.css";

type FilesPaneProps = FilesProps & {
  subscribe: (listener: (message: ChannelMessage) => void) => () => void;
};

type Listing = { code: CodeBody | null; refusal: string; reload: () => void };

function useCodeListing(chat: string, subscribe: FilesPaneProps["subscribe"]): Listing {
  const [code, setCode] = useState<CodeBody | null>(null);
  const [refusal, setRefusal] = useState("");
  const loader = useRef<Loader<CodeBody> | null>(null);
  useEffect((): (() => void) => {
    const fresh = new Loader<CodeBody>(
      async (): Promise<CodeBody> => {
        const reply = await request<CodeBody>(`/api/code?chat=${encodeURIComponent(chat)}`);
        if (!reply.ok) throw new Error(reply.error);
        return reply.body;
      },
      setCode,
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
  }, [chat, subscribe]);
  return { code, refusal, reload: (): void => loader.current?.poke() };
}

export default function FilesPane(props: FilesPaneProps): ReactNode {
  const { chat, subscribe } = props;
  const { code, refusal, reload } = useCodeListing(chat, subscribe);
  if (code) return <FileTree {...props} code={code} reload={reload} />;
  return (
    <p className="work-none file-none" role="status">
      {refusal || "Loading…"}
    </p>
  );
}
