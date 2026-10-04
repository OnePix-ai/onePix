export function sourcePage(text = "Use a three-act structure.", kind: "skill" | "memory" | "style" | "knowledge" = "skill") {
  return { schema_version: 1 as const, ref: { id: `resource.${kind}`, kind, scope: { kind: "global" as const }, revision: 0, digest: "a".repeat(64) }, source: kind === "skill" ? { kind: "skill_file" as const, path: "SKILL.md" } : { kind: "body" as const }, offset: 0, total_bytes: new TextEncoder().encode(text).byteLength, format: kind === "skill" ? "text" as const : "json" as const, page_digest: "b".repeat(64), completeness: "whole" as const, text };
}
