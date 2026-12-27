/** The mark of luxebots: the slip a human signs, with two eyes (the same drawing as `public/icon.svg`). */
export default function Mark(p: { size: number }) {
  return (
    <svg width={p.size} height={p.size} viewBox="2 2 60 60" aria-hidden focusable="false">
      <path
        d="M16 4h28l16 16v28a12 12 0 0 1-12 12H16A12 12 0 0 1 4 48V16A12 12 0 0 1 16 4z"
        fill="#ffcb47"
      />
      <path d="M44 4l16 16H50a6 6 0 0 1-6-6z" fill="#d18e00" />
      <rect x="17" y="27" width="8" height="16" rx="4" fill="#2a1e00" />
      <rect x="39" y="27" width="8" height="16" rx="4" fill="#2a1e00" />
    </svg>
  );
}
