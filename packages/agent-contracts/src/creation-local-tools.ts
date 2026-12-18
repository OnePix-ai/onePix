import { creationAssetReferencesSchema, MAX_CREATION_ASSET_REFERENCES } from "@onepix/domain";
import { z } from "zod";
import { providerRequestTimeoutPolicy } from "@onepix/model-ports/provider-request-timeouts";
import { preflightJsonValue } from "./safety.js";

export const MAX_CREATION_DISPATCH_MS = providerRequestTimeoutPolicy.max_ms + providerRequestTimeoutPolicy.settlement_ms;
export const creationExecutionTimePolicySchema = z.object({schema_version:z.literal(1),max_active_ms:z.number().int().min(1).max(MAX_CREATION_DISPATCH_MS).nullable(),max_dispatch_ms:z.number().int().min(1).max(MAX_CREATION_DISPATCH_MS)}).strict().refine(value=>value.max_active_ms===null||value.max_dispatch_ms<=value.max_active_ms);
export type CreationExecutionTimePolicy = z.infer<typeof creationExecutionTimePolicySchema>;
const legacy = z.object({
  schema_version: z.literal(1),
  resource_mutations: z.array(z.object({
    // Immutable grants retain the retired identifier for identity verification.
    // Actual mutation approval also requires a registered command.
    id: z.enum(["resources.style.mutate", "resources.knowledge.mutate", "resources.memory.mutate", "resources.skill.mutate", "resources.skill.trial", "resources.skill.prove", "resources.author"]),
    version: z.literal("1.0.0"),
  }).strict()).max(7),
  workspace_mutations: z.array(z.object({
    id: z.enum(["workspace.write", "workspace.patch", "workspace.mkdir", "workspace.copy", "workspace.move", "workspace.trash", "workspace.restore", "workspace.import", "workspace.export"]),
    version: z.literal("1.0.0"),
  }).strict()).max(9).optional(),
  source_mutations: z.array(z.object({ id: z.enum(["creation.source.adopt","creation.source.refresh","creation.screenplay.revise","creation.caption.restore"]), version: z.literal("1.0.0") }).strict()).max(4).optional(),
  // Historical admissions retain assets.rebind in their immutable authority proof.
  asset_mutations:z.array(z.object({id:z.enum(["assets.adopt","assets.archive","assets.rebind","assets.export","assets.import","assets.register","assets.promote","assets.copy","assets.edit","assets.restore"]),version:z.literal("1.0.0")}).strict()).max(10).optional(),
  asset_publication:z.object({write_global:z.boolean()}).strict().optional(),
  asset_access:z.object({references:creationAssetReferencesSchema.optional(),read_global:z.boolean(),write_global:z.boolean(),read_projects:z.array(z.string().regex(/^project_[a-z0-9]{26}$/u)).max(8).refine(ids=>new Set(ids).size===ids.length).optional()}).strict().optional(),
  quality_mutations: z.array(z.object({id:z.literal("creation.quality.repair"),version:z.literal("1.0.0")}).strict()).max(1).optional(),
  max_tool_calls: z.number().int().min(1).max(64),
  max_time_ms: z.number().int().min(1).max(600_000),
}).strict();
const policy=z.discriminatedUnion("schema_version",[legacy,legacy.extend({schema_version:z.literal(2),max_model_calls:z.number().int().min(1).max(128).nullable(),max_tool_calls:z.number().int().min(1).max(128).nullable(),max_time_ms:z.number().int().min(1).max(MAX_CREATION_DISPATCH_MS),active_time:creationExecutionTimePolicySchema})]).refine(value => new Set(value.resource_mutations.map(ref => ref.id)).size === value.resource_mutations.length, "Duplicate resource mutation grant");
/** Explicit original host authority; parsing never supplies a missing grant. */
export const creationLocalToolPolicySchema = z.preprocess((value, ctx) => {
  const parsed = preflightJsonValue(value, { maxSerializedBytes: 32 * 1024, maxStringBytes: 256, maxDepth: 8, maxNodes: 768, maxObjectKeys: 12, maxArrayItems: MAX_CREATION_ASSET_REFERENCES });
  if (parsed.ok) return parsed.value;
  ctx.addIssue({ code: "custom", message: "Invalid local tool policy" });
  return z.NEVER;
}, policy);
export type CreationLocalToolPolicy = z.infer<typeof creationLocalToolPolicySchema>;
/** New host-authored requests opt in explicitly. Never apply this while loading old evidence. */
const hostPolicy = policy.parse({
  schema_version: 2,
  max_model_calls:null,
  // Contain the shared maximum provider request plus settlement for new host requests.
  active_time:{schema_version:1,max_active_ms:null,max_dispatch_ms:MAX_CREATION_DISPATCH_MS},
  resource_mutations: ["resources.style.mutate", "resources.knowledge.mutate", "resources.skill.mutate", "resources.skill.trial", "resources.skill.prove", "resources.author"].map(id => ({ id, version: "1.0.0" })),
  workspace_mutations: ["workspace.write", "workspace.patch", "workspace.mkdir", "workspace.copy", "workspace.move", "workspace.trash", "workspace.restore", "workspace.import", "workspace.export"].map(id => ({ id, version: "1.0.0" })),
  source_mutations: [{ id: "creation.source.adopt", version: "1.0.0" },{ id: "creation.source.refresh", version: "1.0.0" },{ id: "creation.screenplay.revise", version: "1.0.0" },{id:"creation.caption.restore",version:"1.0.0"}],
  asset_mutations:["assets.adopt","assets.archive","assets.export","assets.import","assets.register","assets.promote","assets.copy","assets.edit","assets.restore"].map(id=>({id,version:"1.0.0"})),
  asset_access:{read_global:true,write_global:false},
  asset_publication:{write_global:false},
  quality_mutations: [{id:"creation.quality.repair",version:"1.0.0"}],
  max_tool_calls: null,
  max_time_ms: MAX_CREATION_DISPATCH_MS,
});
for (const ref of hostPolicy.resource_mutations) Object.freeze(ref);
Object.freeze(hostPolicy.resource_mutations);
for (const ref of hostPolicy.workspace_mutations ?? []) Object.freeze(ref);
Object.freeze(hostPolicy.workspace_mutations);
for (const ref of hostPolicy.source_mutations ?? []) Object.freeze(ref);
Object.freeze(hostPolicy.source_mutations);
for (const ref of hostPolicy.quality_mutations ?? []) Object.freeze(ref);
Object.freeze(hostPolicy.quality_mutations);
if(hostPolicy.schema_version===2)Object.freeze(hostPolicy.active_time);
export const defaultCreationLocalToolPolicy: CreationLocalToolPolicy = Object.freeze(hostPolicy);

for(const ref of hostPolicy.asset_mutations??[])Object.freeze(ref);Object.freeze(hostPolicy.asset_mutations);Object.freeze(hostPolicy.asset_access);Object.freeze(hostPolicy.asset_publication);
