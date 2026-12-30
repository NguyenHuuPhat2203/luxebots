import {
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useState,
} from "react";
import { useClock, useRepoRoot } from "../blocks/Frame";
import { roleName } from "../format";
import { type Act, actsOn, agentCells, type JobRow } from "../job_rows";
import Face from "./Face";

export type OnAct = (row: JobRow, act: Act, text: string) => Promise<string | null>;

type AskingAct = Exclude<Act, "stop">;

const ACT_LABEL: Record<Act, string> = { stop: "Stop", steer: "Steer", revive: "Revive" };
const PROMPT: Record<AskingAct, string> = {
  steer: "Tell it something",
  revive: "What should it do next",
};
const RUN_STATE_LABEL: Record<JobRow["status"], string> = {
  running: "Working",
  done: "Finished",
  failed: "Failed",
  stopped: "Stopped",
};
const FACE_SIZE_PX = 42;
const MS_PER_SECOND = 1000;

type RowActions = {
  asking: { key: string; act: AskingAct } | null;
  text: string;
  refusal: { key: string; text: string } | null;
  isBusy: boolean;
  setText: (text: string) => void;
  close: () => void;
  press: (row: JobRow, act: Act) => void;
  send: (row: JobRow, act: Act, message: string) => Promise<void>;
};

function useRowActions(onAct: OnAct | undefined): RowActions {
  const [asking, setAsking] = useState<RowActions["asking"]>(null);
  const [text, setText] = useState("");
  const [refusal, setRefusal] = useState<RowActions["refusal"]>(null);
  const [isBusy, setBusy] = useState(false);

  async function send(row: JobRow, act: Act, message: string): Promise<void> {
    if (!onAct) return;
    setBusy(true);
    const reason = await onAct(row, act, message);
    setBusy(false);
    if (reason === null) {
      setAsking(null);
      setText("");
      setRefusal(null);
    } else {
      setRefusal({ key: row.key, text: reason });
    }
  }

  function press(row: JobRow, act: Act): void {
    setRefusal(null);
    if (act === "stop") return void send(row, act, "");
    const isOpen = asking?.key === row.key && asking.act === act;
    setAsking(isOpen ? null : { key: row.key, act });
    setText("");
  }

  const close = (): void => setAsking(null);
  return { asking, text, refusal, isBusy, setText, close, press, send };
}

type AgentsProps = {
  rows: readonly JobRow[];
  onPick: (row: number) => void;
  onAct?: OnAct;
};

export default function Agents({ rows, onPick, onAct }: AgentsProps): ReactNode {
  const actions = useRowActions(onAct);
  return (
    <ul className="crew">
      {rows.map((job) => (
        <AgentRow
          key={job.key}
          job={job}
          actions={actions}
          mayAct={onAct !== undefined}
          onPick={onPick}
        />
      ))}
    </ul>
  );
}

function summaryOf(job: JobRow, root: string): { says: string; title: string } {
  const cells = agentCells(job, Date.now() / MS_PER_SECOND, root);
  const numbers = [
    cells.tools && `${cells.tools} tools`,
    cells.requests && `${cells.requests} requests`,
    cells.tokens && `${cells.tokens} tokens`,
    cells.context && `${cells.context} in context`,
  ];
  const says = [job.status === "running" ? "" : RUN_STATE_LABEL[job.status], cells.doing]
    .filter(Boolean)
    .join(": ");
  return { says, title: [says, numbers.filter(Boolean).join(", ")].filter(Boolean).join("\n") };
}

function RowTime({ job }: { job: JobRow }): ReactNode {
  useClock(job.status === "running");
  return <time>{agentCells(job, Date.now() / MS_PER_SECOND).time}</time>;
}

type AgentRowProps = {
  job: JobRow;
  actions: RowActions;
  mayAct: boolean;
  onPick: (row: number) => void;
};

function AgentRow({ job, actions, mayAct, onPick }: AgentRowProps): ReactNode {
  const root = useRepoRoot();
  const asking = actions.asking?.key === job.key ? actions.asking.act : null;
  const failed = actions.refusal?.key === job.key ? actions.refusal.text : null;
  const { says, title } = summaryOf(job, root);
  const { row: transcriptRow } = job;
  return (
    <li>
      <Person
        name={job.name}
        state={job.status === "running" ? "run" : "off"}
        says={says || RUN_STATE_LABEL[job.status]}
        title={title}
        onPick={transcriptRow === undefined ? undefined : () => onPick(transcriptRow)}
      >
        <RowTime job={job} />
        {(mayAct ? actsOn(job) : []).map((act) => (
          <button
            key={act}
            type="button"
            className="ghost person-action"
            disabled={actions.isBusy}
            aria-pressed={asking === act}
            aria-label={`${ACT_LABEL[act]} ${roleName(job.name)}`}
            onClick={() => actions.press(job, act)}
          >
            {ACT_LABEL[act]}
          </button>
        ))}
      </Person>
      {asking !== null && <AskForm job={job} act={asking} actions={actions} />}
      {failed !== null && (
        <p className="note" role="alert">
          {failed}
        </p>
      )}
    </li>
  );
}

type AskFormProps = { job: JobRow; act: AskingAct; actions: RowActions };

function AskForm({ job, act, actions }: AskFormProps): ReactNode {
  const { text, isBusy } = actions;
  return (
    <form
      className="crew-ask"
      onSubmit={(event: FormEvent): void => {
        event.preventDefault();
        if (text.trim() !== "") void actions.send(job, act, text.trim());
      }}
    >
      <input
        ref={focusWhenShown}
        value={text}
        placeholder={PROMPT[act]}
        aria-label={`${PROMPT[act]} (${roleName(job.name)})`}
        onChange={(event: ChangeEvent<HTMLInputElement>): void =>
          actions.setText(event.target.value)
        }
        onKeyDown={(event: KeyboardEvent): void => {
          if (event.key === "Escape") actions.close();
        }}
      />
      <button type="submit" disabled={isBusy || text.trim() === ""}>
        Send
      </button>
    </form>
  );
}

function focusWhenShown(element: HTMLInputElement | null): void {
  element?.focus();
}

type PersonProps = {
  name: string;
  state: "run" | "need" | "off";
  head?: string;
  says: string;
  title?: string;
  onPick?: () => void;
  children?: ReactNode;
};

export function Person({
  name,
  state,
  head,
  says,
  title,
  onPick,
  children,
}: PersonProps): ReactNode {
  const body = (
    <>
      <Face name={name} size={FACE_SIZE_PX} state={state} />
      <b>{head ?? roleName(name)}</b>
      <small>{says}</small>
    </>
  );
  return (
    <div className="person" title={title}>
      {onPick ? (
        <button type="button" onClick={onPick}>
          {body}
        </button>
      ) : (
        <div>{body}</div>
      )}
      {children}
    </div>
  );
}
