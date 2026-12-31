export type NumberSource = {
  script: string;
  data: string[];
  metric: string | null;
  note: string;
};

const SCHEME: string = "source:";
const METRIC_SLUG: RegExp = /^[a-z0-9_]+$/;
const FIRST_PRINTABLE_CODE: number = 32;

function projectPath(path: string): string | null {
  const file = path.replaceAll("\\", "/").replace(/^\.\//, "");
  const parts = file.split("/");
  const isInside = parts.every((part) => part !== "" && part !== "." && part !== "..");
  const isPlain = [...file].every(
    (character) => character !== ":" && character.charCodeAt(0) >= FIRST_PRINTABLE_CODE,
  );
  return isInside && isPlain ? file : null;
}

function decodedPath(encoded: string): string | null {
  try {
    return projectPath(decodeURIComponent(encoded));
  } catch {
    return null;
  }
}

export function numberSourceOf(href: string, note: string): NumberSource | null {
  if (!href.startsWith(SCHEME)) return null;
  const [path, ...query] = href.slice(SCHEME.length).split("?");
  const script = decodedPath(path);
  const asked = new URLSearchParams(query.join("?"));
  const named = asked
    .getAll("data")
    .flatMap((value) => value.split(","))
    .filter(Boolean);
  const data = named.map(projectPath).filter((file) => file !== null);
  const metric = asked.get("metric");
  const isBadMetric = metric !== null && !METRIC_SLUG.test(metric);
  if (script === null || data.length !== named.length || isBadMetric) return null;
  return { script, data, metric, note };
}
