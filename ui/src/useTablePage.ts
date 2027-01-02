import { useEffect, useState } from "react";
import type { ChannelMessage, TableBody } from "../../src/core/wire.ts";
import { request } from "./api.ts";
import { Loader, touches } from "./change_view.ts";
import { ROWS_PER_PAGE, pageOf } from "./table_page.ts";

export type ShownTable = Exclude<TableBody, { why: string }>;

const pageByTable = new Map<string, number>();
const sheetByFile = new Map<string, string>();

type TablePageArguments = {
  chat: string;
  file: string;
  subscribe: (listener: (message: ChannelMessage) => void) => () => void;
};

export type TablePage = {
  table: ShownTable | null;
  sheetNames: string[];
  sheet: string;
  from: number;
  draftKey: string;
  refusal: string;
  setRefusal: (refusal: string) => void;
  showSheet: (sheet: string) => void;
  showFrom: (from: number) => void;
};

export function useTablePage({ chat, file, subscribe }: TablePageArguments): TablePage {
  const fileKey = `${chat}|${file}`;
  const [sheet, setSheet] = useState((): string => sheetByFile.get(fileKey) ?? "");
  const draftKey = `${fileKey}|${sheet}`;
  const [from, showFrom] = useState((): number => pageByTable.get(draftKey) ?? 0);
  const [table, setTable] = useState<ShownTable | null>(null);
  const [sheetNames, setSheetNames] = useState<string[]>([]);
  const [refusal, setRefusal] = useState("");
  useEffect((): (() => void) => {
    pageByTable.set(draftKey, from);
    const loader = new Loader<TableBody>(
      async (): Promise<TableBody> => {
        const query = new URLSearchParams({
          chat,
          file,
          from: String(from),
          count: String(ROWS_PER_PAGE),
          sheet,
        });
        const reply = await request<TableBody>(`/api/code/table?${query}`);
        return reply.ok ? reply.body : { why: reply.error };
      },
      (body: TableBody): void => {
        setRefusal(body.why ?? "");
        if (body.why !== undefined) return;
        setTable(body);
        setSheetNames(body.sheets ?? []);
        const isShorterThanPage = from > 0 && from >= body.total;
        if (isShorterThanPage) showFrom(pageOf(body.total, body.total));
      },
      setRefusal,
    );
    loader.poke();
    const unsubscribe = subscribe((message: ChannelMessage): void => {
      if (touches(message, chat)) loader.poke();
    });
    return (): void => {
      unsubscribe();
      loader.stop();
    };
  }, [chat, file, from, draftKey, sheet, subscribe]);
  const showSheet = (next: string): void => {
    sheetByFile.set(fileKey, next);
    setSheet(next);
    setTable(null);
    showFrom(pageByTable.get(`${fileKey}|${next}`) ?? 0);
  };
  return {
    table,
    sheetNames,
    sheet,
    from,
    draftKey,
    refusal,
    setRefusal,
    showSheet,
    showFrom,
  };
}
