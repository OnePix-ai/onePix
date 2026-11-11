import { settingsResourceRequestSchema } from "@onepix/contracts";
import { loadProviderSettingsCatalog } from "../../packages/node-engine/src/internal/main/provider-settings-catalog.js";
import { skillDefinitionSchema } from "../../packages/library-management/src/records.js";
import { describe, expect, it } from "vitest";

describe("current first-release runtime boundary", () => {
  it("rejects an obsolete standalone Skill definition", () => {
    expect(skillDefinitionSchema.safeParse({ kind: "manifest-v1", manifest: {
      schema_version: 1, id: "old.skill", version: "1.0.0", instructions: "Old skill",
      allowed_tools: [], input_schema: {type:"object"}, output_schema: {type:"object"},
      execution: {allowed_commands:[{id:"pipeline.execute",version:"1.0.0"}],completion_artifact_kinds:["note"],max_retries:0,max_turns:1,worker_role:"worker"},
    } }).success).toBe(false);
  });
  it.each([1, 2, 3, 4, 5])("rejects obsolete provider snapshot version %i", (schema_version) => {
    expect(() => loadProviderSettingsCatalog({ schema_version, revision: 0, defaults: {}, profiles: [], ...(schema_version === 5 ? { agent_defaults: {} } : {}) })).toThrow();
  });
  it("loads the current provider catalog without migration", () => {
    expect(loadProviderSettingsCatalog({ schema_version: 6, revision: 0, defaults: {}, profiles: [], agent_defaults: {} })).toEqual({ schema_version: 6, revision: 0, defaults: {}, profiles: [], agent_defaults: {} });
  });
  it("accepts the knowledge library and rejects the removed memory library", () => {
    const target = { kind: "workspace" };
    const request = (resource_kind: string) => settingsResourceRequestSchema.safeParse({
      target, action: { kind: "list", resource_kind, query: "", lifecycle: "live" },
    });
    expect(request("knowledge").success).toBe(true);
    expect(request("memory").success).toBe(false);
  });
  it.each([
    { kind: "recovery_list", resource_kind: "memory", offset: 0 },
    { kind: "recovery_read", resource_kind: "style", source_id: "old.style", source_revision: 0, source_digest: "a".repeat(64), offset: 0 },
    { kind: "recover", resource_kind: "memory", source_id: "old.memory", source_revision: 0, source_digest: "a".repeat(64), id: "new.memory" },
  ])("rejects obsolete resource actions: $kind", (action) => {
    expect(settingsResourceRequestSchema.safeParse({ target: { kind: "workspace" }, action }).success).toBe(false);
  });
});
