import { type ReactNode, useState } from "react";

import type { Shots } from "../../src/wire.ts";

const TITLE: Record<string, string> = {
  spec: "Spec ready",
  plan: "Plan ready",
  change: "Change ready to merge",
  bugs: "Bugs found: confirm classification",
  done: "All passed: deploy?",
};

/** The screenshots a gate's `data` carries (only a done or bugs gate has any). */
export const shotsOf = (gate: string, data?: object | null) =>
  gate === "done" || gate === "bugs" ? (data as Shots | null | undefined) : null;

/** The top of a slip: the gate (with the feature when the slip is docked for one other than the open one) and what it asks;
 *  `children` is the right-hand side (the stamp, the details button). */
export function GateHead(p: { gate: string; fid?: string; children?: ReactNode }) {
  return (
    <div className="ask-title">
      <span>
        <span className="ask-gate">
          {p.fid ? `${p.fid} · ` : ""}
          {p.gate}
        </span>
        {TITLE[p.gate] ?? "Your decision is needed"}
      </span>
      {p.children}
    </div>
  );
}

export function GateShots({ seen }: { seen: Shots }) {
  return (
    <div className="ask-shots">
      {seen.shots.map((s) => {
        const src = `/api/features/${seen.feature}/shots/${s.name}`;
        return (
          <a key={s.name} href={src} target="_blank" rel="noreferrer" title="Open the screenshot">
            <img src={src} alt={s.note || s.name} loading="lazy" />
            <span>{s.note || s.name}</span>
          </a>
        );
      })}
    </div>
  );
}

/** A gate slip in the transcript, as a receipt: what was asked, dimmed and cut to a few lines until opened; the live slip
 *  (AskCard) is where it is signed. */
export default function GateRecord(p: {
  gate: string;
  text: string;
  data?: object | null;
  id?: number;
}) {
  const [open, setOpen] = useState(false);
  const seen = shotsOf(p.gate, p.data);
  const long = p.text.length > 360 || p.text.split("\n").length > 7;
  return (
    <div className={open ? "ask off record open" : "ask off record"} data-row={p.id}>
      <GateHead gate={p.gate}>
        {long && (
          <button
            type="button"
            className="edit"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? "Show less" : "Show all"}
          </button>
        )}
      </GateHead>
      <pre className="ask-text">{p.text}</pre>
      {seen && <GateShots seen={seen} />}
    </div>
  );
}
