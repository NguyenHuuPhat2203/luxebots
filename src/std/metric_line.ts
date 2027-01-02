const METRIC_LINE: RegExp =
  /^METRIC[ \t]+([A-Za-z_][\w.-]*)=([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)$/;

export interface Metric {
  name: string;
  value: number;
}

export function readMetric(output: string, name: string | null = null): Metric | null {
  let found: Metric | null = null;
  for (const line of output.split("\n")) {
    const match = METRIC_LINE.exec(line.trim());
    if (match && (name === null || match[1] === name)) {
      found = { name: match[1], value: Number(match[2]) };
    }
  }
  return found;
}
