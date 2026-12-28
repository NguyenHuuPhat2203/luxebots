import { colorFor, lookFor } from "../office/colors";

const INK = "#27323f";

/** A role's chibi head as a small SVG: the face of its `LOOK` (skin, hair, glasses, headphones, hard hat, robot) over a
 *  collar in the role's colour. A custom agent gets its face from the hash of its name, as in the office. */
export default function Avatar(p: { name: string; size?: number }) {
  const { skin, hair, style, glasses, phones } = lookFor(p.name);
  const robot = style === "robot";
  return (
    <svg
      className="chibi"
      width={p.size ?? 20}
      height={p.size ?? 20}
      viewBox="0 0 24 24"
      aria-hidden
      focusable="false"
    >
      <path d="M3 24c0-4.6 3.8-7 9-7s9 2.4 9 7z" fill={colorFor(p.name)} />
      {robot ? (
        <>
          <rect x="4.5" y="4" width="15" height="13" rx="4.5" fill={skin} stroke={hair} />
          <rect x="6.5" y="8" width="11" height="6" rx="2.5" fill={INK} />
          <circle cx="9.5" cy="11" r="1.2" fill="#6fe3ff" />
          <circle cx="14.5" cy="11" r="1.2" fill="#6fe3ff" />
          <path d="M12 4V1.5" stroke={hair} strokeWidth="1.2" />
          <circle cx="12" cy="1.5" r="1.2" fill={colorFor(p.name)} />
        </>
      ) : (
        <>
          {style === "long" && <ellipse cx="12" cy="12.5" rx="9" ry="9.5" fill={hair} />}
          {style === "bun" && <circle cx="12" cy="2.6" r="2.6" fill={hair} />}
          <ellipse cx="12" cy="11" rx="7.6" ry="7.2" fill={skin} />
          {style === "hardhat" ? (
            <>
              <path d="M4.4 9.5a7.6 7.2 0 0 1 15.2 0z" fill={hair} />
              <rect x="3" y="9" width="18" height="2" rx="1" fill={hair} />
            </>
          ) : style === "curly" ? (
            [5.5, 8.5, 12, 15.5, 18.5].map((x) => (
              <circle key={x} cx={x} cy={x === 12 ? 4.4 : 5.8} r="2.7" fill={hair} />
            ))
          ) : (
            <path
              d="M4.4 10.5C4.4 5.6 7.6 3.8 12 3.8s7.6 1.8 7.6 6.7c-2.4-.2-4.6-1.6-6-3.4-1.6 2.2-4.4 3.2-9.2 3.4z"
              fill={hair}
            />
          )}
          <circle cx="9" cy="12" r="1.1" fill={INK} />
          <circle cx="15" cy="12" r="1.1" fill={INK} />
          <path
            d="M10.5 15a2 2 0 0 0 3 0"
            stroke="#b3554b"
            strokeWidth="1"
            fill="none"
            strokeLinecap="round"
          />
          {glasses && (
            <g fill="none" stroke={INK} strokeWidth="1">
              <circle cx="9" cy="12" r="2.4" />
              <circle cx="15" cy="12" r="2.4" />
              <path d="M11.4 12h1.2" />
            </g>
          )}
          {phones && (
            <>
              <path d="M4.2 11a7.8 7.8 0 0 1 15.6 0" fill="none" stroke={INK} strokeWidth="1.2" />
              <rect x="2.8" y="10.5" width="2.6" height="4.5" rx="1.2" fill={INK} />
              <rect x="18.6" y="10.5" width="2.6" height="4.5" rx="1.2" fill={INK} />
            </>
          )}
        </>
      )}
    </svg>
  );
}
