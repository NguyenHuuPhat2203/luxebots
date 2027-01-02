export type MobileRoute =
  | { kind: "fleet" }
  | { kind: "project"; machineId: string; repo: string }
  | { kind: "chat"; machineId: string; repo: string; chat: string }
  | { kind: "dispatch"; machineId: string | null; repo: string | null }
  | { kind: "pair_reserved"; payload: string };

function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function parseProjectPath(path: string): MobileRoute {
  const parts = path.split("/");
  if (parts[0] !== "" || parts[1] !== "m" || parts[3] !== "p") return { kind: "fleet" };
  if (parts.length !== 5 && !(parts.length === 7 && parts[5] === "c")) return { kind: "fleet" };

  const machineId = decodeSegment(parts[2]);
  const repo = decodeSegment(parts[4]);
  if (!machineId || !repo) return { kind: "fleet" };
  if (parts.length === 5) return { kind: "project", machineId, repo };

  const chat = decodeSegment(parts[6]);
  if (chat === null) return { kind: "fleet" };
  return { kind: "chat", machineId, repo, chat };
}

export function parseHash(hash: string): MobileRoute {
  const stripped = hash.startsWith("#") ? hash.slice(1) : hash;
  if (stripped === "" || stripped === "/") return { kind: "fleet" };
  if (stripped.startsWith("pair=")) {
    return { kind: "pair_reserved", payload: stripped.slice("pair=".length) };
  }

  const queryIndex = stripped.indexOf("?");
  const path = queryIndex >= 0 ? stripped.slice(0, queryIndex) : stripped;
  const query = queryIndex >= 0 ? stripped.slice(queryIndex + 1) : "";

  if (path === "/new") {
    const params = new URLSearchParams(query);
    return {
      kind: "dispatch",
      machineId: params.get("m") || null,
      repo: params.get("p") || null,
    };
  }
  if (query !== "") return { kind: "fleet" };
  return parseProjectPath(path);
}

export function formatHash(route: MobileRoute): string {
  switch (route.kind) {
    case "fleet":
      return "#/";
    case "project":
      return `#/m/${encodeURIComponent(route.machineId)}/p/${encodeURIComponent(route.repo)}`;
    case "chat":
      return `#/m/${encodeURIComponent(route.machineId)}/p/${encodeURIComponent(route.repo)}/c/${encodeURIComponent(route.chat)}`;
    case "dispatch": {
      const params = new URLSearchParams();
      if (route.machineId) params.set("m", route.machineId);
      if (route.repo) params.set("p", route.repo);
      const query = params.toString();
      return query ? `#/new?${query}` : "#/new";
    }
    case "pair_reserved":
      return `#pair=${route.payload}`;
  }
}
