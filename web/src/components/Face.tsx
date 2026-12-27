import Avatar from "./Avatar.tsx";

/** How the one a face is of stands: at work, waiting for the human, or at rest. */
export type FaceState = "run" | "need" | "off";
const SAYS: Record<FaceState, string> = { run: "Working", need: "Waiting for you", off: "At rest" };

/** An agent's face in a circle, with a dot that says how it stands (none without `state`). */
export default function Face(p: { name: string; size?: number; state?: FaceState }) {
  const size = p.size ?? 32;
  return (
    <span className="face" style={{ width: size, height: size }}>
      <Avatar name={p.name} size={Math.round(size * 0.86)} />
      {p.state && <i className={p.state} role="img" aria-label={SAYS[p.state]} />}
    </span>
  );
}
