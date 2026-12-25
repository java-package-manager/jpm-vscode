import { getLocation, type Location } from "jsonc-parser";

const SCOPES = new Set(["runtime", "dev", "test"]);

/** What the text at `offset` of a project.jsonc is, when jpm's repositories can complete it. */
export type Wanted = { what: "key"; typed: string; from: number; to: number } | { what: "version"; key: string; from: number; to: number };

export function wantedAt(text: string, offset: number): Wanted | undefined {
  const at: Location = getLocation(text, offset);
  const node = at.previousNode;
  if (!node || (node.type !== "string" && node.type !== "property") || offset <= node.offset || offset >= node.offset + node.length) return undefined;
  const [scope, key, field] = at.path;
  if (typeof scope !== "string" || !SCOPES.has(scope) || typeof key !== "string") return undefined;
  const range = { from: node.offset, to: node.offset + node.length };
  if (at.isAtPropertyKey) return at.path.length === 2 ? { what: "key", typed: text.slice(node.offset + 1, offset), ...range } : undefined;
  const isVersion = at.path.length === 2 || (at.path.length === 3 && field === "version");
  return isVersion && key.includes(":") && !key.startsWith("workspace:") ? { what: "version", key, ...range } : undefined;
}
