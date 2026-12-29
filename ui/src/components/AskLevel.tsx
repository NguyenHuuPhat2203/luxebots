import { useState } from "react";
import type { Approval } from "../../../src/core/wire.ts";
import { APPROVALS } from "../types.ts";

/** How much the agents may do unasked: put to the human once, before the first task, and again from **Change**. `picked`: what
 *  holds now (null: nothing yet). `onPick` answers why the server refused, or "". */
export default function AskLevel(p: {
  picked: Approval | null;
  onPick: (mode: Approval) => Promise<string>;
  onBack: (() => void) | null;
}) {
  const [mode, setMode] = useState<Approval>(p.picked ?? "exec");
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState("");
  const go = async () => {
    setBusy(true);
    setWhy(await p.onPick(mode));
    setBusy(false);
  };
  return (
    <form
      className="ask-level"
      onSubmit={(e) => {
        e.preventDefault();
        void go();
      }}
    >
      <h1>How much may the agents do on their own?</h1>
      <p>They work on this computer, with your rights. You can change this at any time.</p>
      <fieldset aria-label="What the agents ask you before">
        {APPROVALS.map((a) => (
          <label key={a.mode}>
            <input
              type="radio"
              name="approval"
              checked={mode === a.mode}
              onChange={() => setMode(a.mode)}
            />
            <b>
              {a.name}
              {a.mode === "exec" && <small>Recommended</small>}
            </b>
            <span>{a.about}</span>
          </label>
        ))}
      </fieldset>
      <p className="note">
        This is for a task of one agent. A whole team runs its commands without asking, between the
        steps you approve.
      </p>
      {why && (
        <p className="note" role="alert">
          {why}
        </p>
      )}
      <div>
        {p.onBack && (
          <button type="button" onClick={p.onBack}>
            Back
          </button>
        )}
        <button type="submit" className="primary" disabled={busy}>
          {p.picked === null ? "Continue" : "Save"}
        </button>
      </div>
    </form>
  );
}
