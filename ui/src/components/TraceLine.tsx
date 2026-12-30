import {
  memo,
  type NamedExoticComponent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { formatDuration } from "../blocks.ts";
import { resultInput } from "../feed.ts";
import { money, roleName } from "../format.ts";
import type { TraceMessage } from "../types.ts";
import Avatar from "./Avatar.tsx";
import Face from "./Face.tsx";
import Icon from "./Icon.tsx";
import Markdown from "./Markdown.tsx";

const SPEAKER_FACE_PX: number = 44;
const MS_PER_SECOND: number = 1000;
const COPIED_FEEDBACK_MS: number = 1500;

function RoleTag({ role }: { role: string }): ReactNode {
  return <span className={`role r-${role}`}>{role}</span>;
}

type SpeakerProps = { role: string; at?: number };

function SpeakerView({ role, at: startedAt }: SpeakerProps): ReactNode {
  return (
    <div className="speaker">
      <Face name={role} size={SPEAKER_FACE_PX} />
      <b>{roleName(role)}</b>
      {startedAt !== undefined && (
        <time title={new Date(startedAt * MS_PER_SECOND).toLocaleString()}>
          {new Date(startedAt * MS_PER_SECOND).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
            hourCycle: "h23",
          })}
        </time>
      )}
    </div>
  );
}

export const Speaker: NamedExoticComponent<SpeakerProps> = memo(SpeakerView);

function ignoreRefusedClipboard(): void {}

function CopyButton({ text }: { text: string }): ReactNode {
  const [isCopied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => (): void => clearTimeout(timer.current), []);
  const label = isCopied ? "Copied" : "Copy message";
  const showCopied = (): void => {
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
  };
  return (
    <button
      type="button"
      className="ghost msg-copy"
      aria-label={label}
      title={label}
      onClick={(): void =>
        void navigator.clipboard?.writeText(text).then(showCopied).catch(ignoreRefusedClipboard)
      }
    >
      <Icon name={isCopied ? "check" : "copy"} />
    </button>
  );
}

type ProseProps = { message: TraceMessage; hasHeader: boolean };

function ProseView({ message, hasHeader }: ProseProps): ReactNode {
  const isStreaming = message.kind === "delta";
  return (
    <div className={isStreaming ? "msg live" : "msg"} data-row={message.id}>
      {hasHeader && (
        <div className="msg-head">
          <Avatar name={message.role} />
          <span className={`r-${message.role}`}>{message.role}</span>
        </div>
      )}
      <div className="msg-body">
        <Markdown text={message.text} />
        {!isStreaming && <CopyButton text={message.text} />}
      </div>
    </div>
  );
}

export const Prose: NamedExoticComponent<ProseProps> = memo(ProseView);

function TurnEnd({ message }: { message: TraceMessage }): ReactNode {
  const info = resultInput(message);
  const meta = [
    info.costUsd != null && money(info.costUsd, 3),
    info.durationMs != null && formatDuration(info.durationMs),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className={info.isError ? "turn-end err" : "turn-end"} data-row={message.id}>
      {info.isError && <Icon name="circle-x" />}
      {info.isError || !meta ? message.text : meta}
    </div>
  );
}

type TraceLineProps = { message: TraceMessage };

function TraceLine({ message }: TraceLineProps): ReactNode {
  switch (message.kind) {
    case "text":
      return (
        <div className="line prose" data-row={message.id}>
          <RoleTag role={message.role} /> {message.text}
        </div>
      );
    case "delta":
      return (
        <div className="line prose">
          <RoleTag role={message.role} /> {message.text}
          <span className="cursor" aria-hidden />
        </div>
      );
    case "result":
      return <TurnEnd message={message} />;
    default:
      return null;
  }
}

const MemoizedTraceLine: NamedExoticComponent<TraceLineProps> = memo(TraceLine);
export default MemoizedTraceLine;
