import { z } from "zod";
import { preflightJsonValue } from "./safety.js";

const policy = z.object({
  schema_version: z.literal(1),
  resource_mutations: z.array(z.object({
    id: z.enum(["resources.style.mutate", "resources.knowledge.mutate", "resources.memory.mutate", "resources.skill.mutate", "resources.skill.trial", "resources.skill.prove"]),
    version: z.literal("1.0.0"),
  }).strict()).max(6),
  workspace_mutations: z.array(z.object({
    id: z.enum(["workspace.write", "workspace.patch", "workspace.mkdir", "workspace.copy", "workspace.move", "workspace.trash", "workspace.restore", "workspace.import", "workspace.export"]),
    version: z.literal("1.0.0"),
  }).strict()).max(9).optional(),
  source_mutations: z.array(z.object({ id: z.enum(["creation.source.adopt","creation.source.refresh"]), version: z.literal("1.0.0") }).strict()).max(2).optional(),
  quality_mutations: z.array(z.object({id:z.literal("creation.quality.repair"),version:z.literal("1.0.0")}).strict()).max(1).optional(),
  max_tool_calls: z.number().int().min(1).max(64),
  max_time_ms: z.number().int().min(1).max(600_000),
}).strict().refine(value => new Set(value.resource_mutations.map(ref => ref.id)).size === value.resource_mutations.length, "Duplicate resource mutation grant");
/** Explicit original host authority; parsing never supplies a missing grant. */
export const creationLocalToolPolicySchema = z.preprocess((value, ctx) => {
  const parsed = preflightJsonValue(value, { maxSerializedBytes: 4096, maxStringBytes: 256, maxDepth: 8, maxNodes: 128, maxObjectKeys: 8, maxArrayItems: 9 });
  if (parsed.ok) return parsed.value;
  ctx.addIssue({ code: "custom", message: "Invalid local tool policy" });
  return z.NEVER;
}, policy);
export type CreationLocalToolPolicy = z.infer<typeof creationLocalToolPolicySchema>;
/** New host-authored requests opt in explicitly. Never apply this while loading old evidence. */
const hostPolicy = policy.parse({
  schema_version: 1,
  resource_mutations: ["resources.style.mutate", "resources.knowledge.mutate", "resources.memory.mutate", "resources.skill.mutate", "resources.skill.trial", "resources.skill.prove"].map(id => ({ id, version: "1.0.0" })),
  workspace_mutations: ["workspace.write", "workspace.patch", "workspace.mkdir", "workspace.copy", "workspace.move", "workspace.trash", "workspace.restore", "workspace.import", "workspace.export"].map(id => ({ id, version: "1.0.0" })),
  source_mutations: [{ id: "creation.source.adopt", version: "1.0.0" },{ id: "creation.source.refresh", version: "1.0.0" }],
  quality_mutations: [{id:"creation.quality.repair",version:"1.0.0"}],
  max_tool_calls: 8,
  max_time_ms: 300_000,
});
for (const ref of hostPolicy.resource_mutations) Object.freeze(ref);
Object.freeze(hostPolicy.resource_mutations);
for (const ref of hostPolicy.workspace_mutations ?? []) Object.freeze(ref);
Object.freeze(hostPolicy.workspace_mutations);
for (const ref of hostPolicy.source_mutations ?? []) Object.freeze(ref);
Object.freeze(hostPolicy.source_mutations);
for (const ref of hostPolicy.quality_mutations ?? []) Object.freeze(ref);
Object.freeze(hostPolicy.quality_mutations);
export const defaultCreationLocalToolPolicy: CreationLocalToolPolicy = Object.freeze(hostPolicy);
