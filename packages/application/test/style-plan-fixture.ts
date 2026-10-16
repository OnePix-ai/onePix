import { createHash } from "node:crypto";
import { defaultStyleLayout, type StyleSourceRevision } from "@onepix/domain";
import { canonicalCreationValue } from "../src/creation/contracts.js";
export const stylePlanDigest = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
const ref = (id: string) => ({ id, kind: "style" as const, scope: { kind: "global" as const }, revision: 1, digest: "a".repeat(64) });
export function stylePlanInputFixture(required = false) {
  const source = (id: string, body: StyleSourceRevision["body"]): StyleSourceRevision => {
    const metadata = { schema_version: 1 as const, ref: ref(id), name: id, summary: "", origin: "user" as const, dependencies: [], applicability: { stages: [], tags: [], languages: [], condition: "" }, created_at: "2026-10-16T00:00:00Z", updated_at: "2026-10-16T00:00:00Z" };
    const { digest: _, ...identity } = metadata.ref;
    metadata.ref.digest = stylePlanDigest({ metadata: { ...metadata, ref: identity }, body });
    return { metadata, body };
  };
  const layout = source("layout", { schema_version: 2, style_type: "layout", description: "", spec: defaultStyleLayout });
  const art = source("art", { schema_version: 2, style_type: "art", description: "", spec: { schema_version: 1, medium: "watercolor", palette: "warm amber", texture: "paper grain", lighting: "soft side light", details: "", reference_images: [], native_preset: required ? "unregistered" : null, policy: { importance: required ? "required" : "preferred", mechanisms: required ? ["native-parameter"] : ["prompt-guidance"] } } });
  const preset = source("preset", { schema_version: 2, style_type: "preset", description: "", spec: { schema_version: 1, layout: { ...layout.metadata.ref, kind: "style" }, brand: null, art: { ...art.metadata.ref, kind: "style" }, camera: null } });
  return { task_id: "task_01k00000000000000000000000", request_digest: "b".repeat(64), scope: { kind: "global" as const }, root: preset.metadata.ref, selection: { schema_version: 1 as const, preset: { ...preset.metadata.ref, kind: "style" as const } }, neutral: layout.metadata.ref, sources: [preset, layout, art], shots: [{ id: "shot-1", kind: "image" as const, existing: false, locked: false }] };
}

