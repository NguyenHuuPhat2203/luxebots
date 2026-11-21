import { useEffect, useRef, useState } from "react";
import Icon from "./Icon";
import { ROLES } from "./types";

/** Commands whose arguments are a choice: picking one in the palette opens this box, one
 *  list per step (↑↓, Enter, Esc back) like a CLI menu. Each path ends in one plain command. */
export const BOXES = ["/login", "/settings", "/agents", "/delete", "/approve", "/reject"] as const;
export type Box = (typeof BOXES)[number];

/** `run` is sent when picked; `then` opens the next step (both: send, then ask more). */
type Opt = { label: string; hint?: string; run?: string; then?: Step };
type Step = { title: string; options?: Opt[]; input?: { placeholder: string; secret?: boolean; run: (v: string) => string } };

const MODELS = ["sonnet", "opus", "haiku"];
const WRITERS = ["ai-engineer", "software-engineer", "ui-engineer"]; // Codex only reads (= domain CODER_ROLES)
const EFFORTS = ["low", "medium", "high"];

/** A feature waiting at a gate, as listed by GET /api/features. */
export type Waiting = { id: string; gate: string; task_id: string | null };
const slip = (w: Waiting) => [w.id, w.gate, w.task_id].filter(Boolean).join(" · ");

function first(box: Box, features: string[], waiting: Waiting[]): Step {
  switch (box) {
    case "/login":
      return { title: "sign in with (only one is active)", options: [
        { label: "subscription", hint: "your Claude plan; signs the API key out", run: "/login subscription",
          then: { title: "paste the code from the sign-in link (Esc if already signed in)", input: { placeholder: "code", run: (v) => `/code ${v}` } } },
        { label: "Anthropic API key", hint: "billed per token; signs the subscription out",
          then: { title: "key (checked, never logged)", input: { placeholder: "sk-ant-…", secret: true, run: (v) => `/login api ${v}` } } },
      ] };
    case "/settings":
      return { title: "role", options: [
        { label: "show all", hint: "current per-role picks", run: "/settings" },
        ...ROLES.map((r) => ({ label: r, then: { title: "model", options: [
          ...(WRITERS.includes(r) ? MODELS : [...MODELS, "codex"]).map((m) => ({ label: m, then: { title: "effort", options: [
            { label: "any", hint: "not pinned", run: `/settings ${r} ${m}` },
            ...EFFORTS.map((e) => ({ label: e, run: `/settings ${r} ${m} ${e}` })),
          ] } })),
          { label: "default", hint: "back to the composer's pick", run: `/settings ${r} default` },
        ] } })),
      ] };
    case "/agents":
      return { title: "agents", options: [
        { label: "list", hint: "custom personas in .luxebots/agents/", run: "/agents" },
        { label: "copy a template", hint: "duplicate a built-in persona to edit", then: { title: "role",
          options: ROLES.map((r) => ({ label: r, run: `/agents copy ${r}` })) } },
      ] };
    case "/approve":
      return { title: waiting.length ? "feature to approve" : "no feature is waiting for a decision",
        options: waiting.map((w) => ({ label: slip(w), run: `/approve ${w.id}` })) };
    case "/reject":
      return { title: waiting.length ? "feature to send back" : "no feature is waiting for a decision",
        options: waiting.map((w) => ({ label: slip(w), then: { title: "what to change", input: { placeholder: "what to change", run: (v) => `/reject ${w.id} ${v}` } } })) };
    case "/delete":
      return { title: "feature to wipe and restart", options: features.map((f) => ({ label: f, run: `/delete ${f}` })) };
  }
}

export default function CommandBox(p: { box: Box; features: string[]; waiting: Waiting[]; run: (text: string) => void; close: () => void }) {
  const [stack, setStack] = useState<{ label: string; step: Step }[]>(() => [{ label: p.box, step: first(p.box, p.features, p.waiting) }]);
  const [cur, setCur] = useState(0);
  const [value, setValue] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const { step } = stack[stack.length - 1];
  const opts = step.options ?? [];
  useEffect(() => { if (!step.input) box.current?.focus(); }, [step]);

  const back = () => {
    setCur(0);
    setValue("");
    if (stack.length > 1) setStack(stack.slice(0, -1));
    else p.close();
  };
  const choose = (o: Opt) => {
    if (o.run) p.run(o.run);
    if (!o.then) return p.close();
    setStack([...stack, { label: o.label, step: o.then }]);
    setCur(0);
  };
  const submit = () => {
    const v = value.trim();
    if (!v || !step.input) return;
    p.run(step.input.run(v));
    p.close();
  };

  return (
    <div
      className="cmdbox"
      role="dialog"
      aria-label={p.box}
      tabIndex={-1}
      ref={box}
      onKeyDown={(e) => {
        if (e.key === "Escape") { e.preventDefault(); back(); return; }
        if (step.input || !opts.length) return;
        if (e.key === "ArrowDown") { e.preventDefault(); setCur((cur + 1) % opts.length); }
        if (e.key === "ArrowUp") { e.preventDefault(); setCur((cur + opts.length - 1) % opts.length); }
        if (e.key === "Enter") { e.preventDefault(); choose(opts[cur]); }
      }}
    >
      <div className="head">
        <b>{stack.map((s) => s.label).join(" › ")}</b>
        <span>{step.title}</span>
      </div>
      {step.input ? (
        <input
          autoFocus
          type={step.input.secret ? "password" : "text"}
          autoComplete="off"
          placeholder={step.input.placeholder}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
          aria-label={step.title}
        />
      ) : opts.length ? (
        <ul className="picks" role="listbox">
          {opts.map((o, i) => (
            <li key={o.label} role="option" aria-selected={i === cur} className={i === cur ? "cur" : ""}
              onMouseEnter={() => setCur(i)} onMouseDown={(e) => { e.preventDefault(); choose(o); }}>
              <b>{o.label}</b>
              {o.hint && <span>{o.hint}</span>}
              {o.then && <i className="more"><Icon name="chevron-right" /></i>}
            </li>
          ))}
        </ul>
      ) : (
        <p>Nothing to choose.</p>
      )}
      <div className="keys">{step.input ? "Enter send" : "↑↓ move · Enter choose"} · Esc {stack.length > 1 ? "back" : "close"}</div>
    </div>
  );
}
