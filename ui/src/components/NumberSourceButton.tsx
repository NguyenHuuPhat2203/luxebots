import { type ReactNode, type SyntheticEvent, useId, useRef, useState } from "react";
import type { CodeBody, MetricRow, MetricsBody } from "../../../src/core/wire.ts";
import { request } from "../api.ts";
import { useOpenFile, useSourceChat } from "../blocks/openers.ts";
import type { NumberSource } from "../number_source.ts";
import Icon from "./Icon.tsx";

const EDGE_PX: number = 12;
const GAP_PX: number = 6;
const POPOVER_WIDTH_PX: number = 640;
const POPOVER_HEIGHT_PX: number = 320;

type Loaded = { metric: MetricRow | null; files: ReadonlySet<string> | null };

type Place = { left: number; top?: number; bottom?: number };

function placeUnder(button: DOMRect): Place {
  const widest = Math.min(POPOVER_WIDTH_PX, innerWidth - 2 * EDGE_PX);
  const left = Math.max(EDGE_PX, Math.min(button.left, innerWidth - widest - EDGE_PX));
  if (button.bottom + GAP_PX + POPOVER_HEIGHT_PX <= innerHeight)
    return { left, top: button.bottom + GAP_PX };
  return { left, bottom: innerHeight - button.top + GAP_PX };
}

async function load(metric: string | null, chat: string): Promise<Loaded> {
  const [metrics, code] = await Promise.all([
    request<MetricsBody>("/api/metrics"),
    request<CodeBody>(`/api/code?chat=${encodeURIComponent(chat)}`),
  ]);
  const found = metrics.ok ? metrics.body.metrics.find((row) => row.slug === metric) : undefined;
  return { metric: found ?? null, files: code.ok ? new Set(code.body.files) : null };
}

const endorsedDay = (seconds: number): string =>
  new Date(seconds * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

function Endorsement({ metric }: { metric: MetricRow }): ReactNode {
  if (metric.changed)
    return (
      <span className="number-source-changed">
        <Icon name="triangle-alert" /> changed since it was endorsed
      </span>
    );
  return (
    <span className="number-source-endorsed">
      <Icon name="circle-check" /> endorsed by {metric.endorsedBy || "you"},{" "}
      {endorsedDay(metric.endorsedAt)}
    </span>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }): ReactNode {
  return (
    <span className="number-source-fact">
      <span>{name}</span>
      <span>{children}</span>
    </span>
  );
}

type DetailsProps = {
  source: NumberSource;
  value: string;
  loaded: Loaded;
  close: () => void;
};

function Details({ source, value, loaded, close }: DetailsProps): ReactNode {
  const openFile = useOpenFile();
  const chat = useSourceChat();
  const { metric, files } = loaded;
  const script = metric?.script ?? source.script;
  const named = [...new Set([script, source.script, ...source.data])];
  const missing = files ? named.filter((file) => !files.has(file)) : [];
  const has = (file: string | undefined): file is string =>
    file !== undefined && files?.has(file) === true;
  const rows = source.data.find(has);
  const open = (file: string): void => {
    close();
    openFile?.({ file });
  };
  const runAgain = (): void => {
    close();
    const what = source.note ? `${value} (${source.note})` : value;
    chat?.ask(`Run ${source.script} again and say whether the number still holds: ${what}.`);
  };
  return (
    <>
      <span className="number-source-head">
        <strong>{metric?.name ?? value}</strong>
        {metric && <Endorsement metric={metric} />}
      </span>
      {metric && <Fact name="Means">{metric.means}</Fact>}
      <Fact name="Computed by">
        <code>{script}</code>
      </Fact>
      {(source.data.length > 0 || source.note) && (
        <Fact name="From">
          {source.data.map((file) => (
            <code key={file}>{file}</code>
          ))}{" "}
          {source.note}
        </Fact>
      )}
      {source.script !== script && (
        <Fact name="Printed by">
          <code>{source.script}</code>
        </Fact>
      )}
      {files === null && <span role="alert">The files of this project could not be read.</span>}
      {missing.map((file) => (
        <span key={file} role="alert">
          There is no file {file} in this project.
        </span>
      ))}
      <span className="number-source-actions">
        {openFile && has(script) && (
          <button type="button" onClick={(): void => open(script)}>
            <Icon name="file" /> Open the script
          </button>
        )}
        {openFile && rows && (
          <button type="button" onClick={(): void => open(rows)}>
            <Icon name="file-search" /> Open the rows
          </button>
        )}
        {chat && has(source.script) && (
          <button type="button" onClick={runAgain}>
            <Icon name="refresh-cw" /> Run again
          </button>
        )}
      </span>
    </>
  );
}

type NumberSourceButtonProps = { source: NumberSource; value: string };

export default function NumberSourceButton({ source, value }: NumberSourceButtonProps): ReactNode {
  const id = useId();
  const chat = useSourceChat();
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLSpanElement>(null);
  const [place, setPlace] = useState<Place | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const onToggle = (event: SyntheticEvent): void => {
    if (!(event.nativeEvent as ToggleEvent).newState.startsWith("open")) {
      setPlace(null);
      return;
    }
    if (button.current) setPlace(placeUnder(button.current.getBoundingClientRect()));
    setLoaded(null);
    void load(source.metric, chat?.chat ?? "").then(setLoaded);
  };
  return (
    <>
      <button type="button" className="number-source" ref={button} popoverTarget={id}>
        {value}
      </button>
      <span
        id={id}
        ref={popover}
        popover="auto"
        role="dialog"
        aria-label={`Where ${value} comes from`}
        className="number-source-popover"
        style={place ?? undefined}
        onToggle={onToggle}
      >
        {place && loaded && (
          <Details
            source={source}
            value={value}
            loaded={loaded}
            close={(): void => popover.current?.hidePopover()}
          />
        )}
      </span>
    </>
  );
}
