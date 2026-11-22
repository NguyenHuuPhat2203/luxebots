/**
 * Core of the human-gated AI software team harness.
 *
 * Layers (inner -> outer): domain -> brain / sessions -> agents -> orchestrator / lobby / context.
 */
export {
  Agent,
  AgentError,
  agent,
  BusinessAnalystAgent,
  CoderAgent,
  PERSONAS,
  ReviewAgent,
  type Route,
  RouterAgent,
  TEAM,
  TechLeadAgent,
} from "./agents.ts";
export { Background } from "./background.ts";
export { Brain, BrainError, FakeBrain } from "./brain.ts";
export { ClaudeBrain } from "./claude.ts";
export {
  type BrainRequest,
  type BrainResult,
  BugKind,
  type Changeset,
  CODER_ROLES,
  type Criterion,
  type Finding,
  Plan,
  type PlanTask,
  type Question,
  type Report,
  Role,
  type SandboxPolicy,
  type Spec,
  type Task,
  Verify,
} from "./domain.ts";
export { InMemorySessionStore, JsonSessionStore, SessionStore } from "./sessions.ts";
