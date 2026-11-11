import { describe, expect, it } from "vitest";
import {
  resourceCatalogPageSchema,
  resourceCatalogChangeSchema,
  resourceChangesPageSchema,
  resourceCommitReceiptSchema,
  resourceDefaultBindingSchema,
  resourceDescriptorSchema,
  resourceRevisionRefSchema,
  resourceScopeSchema,
} from "../src/resources.js";

const global = { kind: "global" } as const;
const project = { kind: "project", project_id: `project_${"a".repeat(26)}` } as const;
const otherProject = { kind: "project", project_id: `project_${"b".repeat(26)}` } as const;
const now = "2026-09-07T00:00:00Z";
const digest = "a".repeat(64);
const ref = { id: "style.custom", kind: "style", scope: global, revision: 2, digest } as const;
const slot = { scope: global, kind: "style", purpose: "video" } as const;
const binding = { schema_version: 1, ...slot, revision: 1, target: ref, updated_at: now } as const;
const status = {
  lifecycle: "live", requested_enabled: true, effective_ref: ref,
  validation: { state: "passed", ref, issues: [] },
  projection: { state: "ready", ref, issues: [] },
} as const;
function permissions(allowed: readonly string[]) {
  const all = ["read", "history", "preview", "clone", "update", "trash", "restore", "validate", "set_enabled", "set_default", "rebuild_projection"];
  return { allowed_operations: [...allowed], restrictions: all.filter((operation) => !allowed.includes(operation)).map((operation) => ({ operation, code: "unsupported_capability", message: "Operation not supported in this context" })) };
}
function descriptor() {
  return {
    schema_version: 1, ref, name: "自定义样式", summary: "可读的视觉规则",
    applicability: { stages: ["storyboard"], tags: ["访谈"], languages: ["zh"], condition: "适合人物访谈" },
    origin: "agent", dependencies: [], created_at: now, updated_at: now,
    state_revision: 3, status, default_bindings: [binding],
    system_protected: false, ...permissions(["read", "update", "trash"]),
  };
}

describe("resource metadata authority", () => {
  it("accepts the current resource kinds and rejects retired memory refs", () => {
    for (const kind of ["style", "knowledge", "skill"]) {
      expect(resourceRevisionRefSchema.safeParse({ ...ref, kind }).success).toBe(true);
    }
    expect(resourceRevisionRefSchema.safeParse({ ...ref, kind: "memory" }).success).toBe(false);
  });

  it("exposes an exact derived manifest only for a ready projection", () => {
    const manifest = { schema_version: 1, task_id: `task_${"a".repeat(26)}`, id: `res_${"a".repeat(26)}`, digest };
    const ready = { ...descriptor(), status: { ...status, projection: { ...status.projection, manifest_ref: manifest } } };
    expect(resourceDescriptorSchema.parse(ready).status.projection.manifest_ref).toEqual(manifest);
    for (const state of ["pending", "failed", "not_required"]) {
      expect(resourceDescriptorSchema.safeParse({ ...ready, status: { ...ready.status, effective_ref: null, projection: { ...ready.status.projection, state } } }).success).toBe(false);
    }
  });

  it("binds exact scoped identities without accepting paths or incomplete refs", () => {
    expect(resourceRevisionRefSchema.parse(ref)).toEqual(ref);
    expect(resourceRevisionRefSchema.parse({ ...ref, scope: project })).not.toEqual(ref);
    for (const invalid of [{ ...ref, id: "../style" }, { ...ref, digest: undefined }, { ...ref, revision: -1 }, { ...ref, revision: 1.5 }, { ...ref, path: "/tmp/private" }]) {
      expect(resourceRevisionRefSchema.safeParse(invalid).success).toBe(false);
    }
    expect(resourceScopeSchema.safeParse({ ...global, project_id: project.project_id }).success).toBe(false);
    expect(resourceScopeSchema.safeParse({ kind: "project" }).success).toBe(false);
  });

  it("keeps a custom default mutable and permits a mutable binding to system content", () => {
    expect(resourceDescriptorSchema.parse(descriptor()).allowed_operations).toContain("update");
    expect(resourceDefaultBindingSchema.parse(binding).target).toEqual(ref);
    expect(resourceDescriptorSchema.parse({ ...descriptor(), origin: "system", system_protected: true, ...permissions(["read", "clone", "set_default"]) }).system_protected).toBe(true);
    expect(resourceDescriptorSchema.safeParse({ ...descriptor(), origin: "system", system_protected: true }).success).toBe(false);
    expect(resourceDescriptorSchema.safeParse({ ...descriptor(), restrictions: [{ operation: "update", code: "scope_denied", message: "Outside task scope" }] }).success).toBe(false);
  });

  it("requires an actionable reason for every denied operation", () => {
    expect(resourceDescriptorSchema.safeParse({ ...descriptor(), allowed_operations: ["read"], restrictions: [] }).success).toBe(false);
    expect(resourceDescriptorSchema.parse({ ...descriptor(), ...permissions(["read"]) }).restrictions).toHaveLength(10);
  });

  it("requires a new textual ID in derived resource metadata across scopes", () => {
    expect(resourceDescriptorSchema.safeParse({ ...descriptor(), derived_from: { ...ref, scope: project } }).success).toBe(false);
    expect(resourceDescriptorSchema.parse({ ...descriptor(), derived_from: { ...ref, id: "style.parent", scope: project } }).derived_from?.id).toBe("style.parent");
  });

  it("validates default target kind and directional scope", () => {
    expect(resourceDefaultBindingSchema.parse({ ...binding, scope: project }).target).toEqual(ref);
    expect(resourceDefaultBindingSchema.parse({ ...binding, target: null }).target).toBeNull();
    for (const invalid of [
      { ...binding, target: { ...ref, kind: "memory" } },
      { ...binding, target: { ...ref, scope: project } },
      { ...binding, scope: project, target: { ...ref, scope: otherProject } },
    ]) expect(resourceDefaultBindingSchema.safeParse(invalid).success).toBe(false);
  });

  it("retains an older effective version when a newer candidate fails validation", () => {
    const old = { ...ref, revision: 1, digest: "b".repeat(64) };
    const candidate = { ...descriptor(), status: { ...status, effective_ref: old, validation: { state: "failed", ref, issues: ["Example did not pass"] } } };
    expect(resourceDescriptorSchema.parse(candidate).status.effective_ref).toEqual(old);
    for (const patch of [
      { effective_ref: { ...ref, revision: 3 } },
      { effective_ref: { ...ref, scope: project } },
      { effective_ref: { ...ref, digest: "c".repeat(64) } },
      { requested_enabled: false },
      { lifecycle: "trashed" },
      { effective_ref: ref },
    ]) expect(resourceDescriptorSchema.safeParse({ ...candidate, status: { ...candidate.status, ...patch } }).success).toBe(false);
    expect(resourceDescriptorSchema.parse({ ...candidate, status: { ...candidate.status, requested_enabled: false, effective_ref: null } }).status.effective_ref).toBeNull();
  });

  it("detaches nested parsed metadata from subsequent caller mutation", () => {
    const input = descriptor();
    const parsed = resourceDescriptorSchema.parse(input);
    input.applicability.tags.push("changed");
    input.allowed_operations.length = 0;
    expect(parsed.applicability.tags).toEqual(["访谈"]);
    expect(parsed.allowed_operations).toContain("update");
  });

  it("requires matching projection readiness while retaining an older ready effective ref", () => {
    for (const state of ["pending", "failed"]) {
      expect(resourceDescriptorSchema.safeParse({ ...descriptor(), status: { ...status, projection: { state, ref, issues: [] } } }).success).toBe(false);
    }
    expect(resourceDescriptorSchema.parse({ ...descriptor(), status: { ...status, effective_ref: { ...ref, revision: 1, digest: "b".repeat(64) }, projection: { state: "failed", ref, issues: ["Index failed"] } } }).status.effective_ref?.revision).toBe(1);
    expect(resourceDescriptorSchema.parse({ ...descriptor(), status: { ...status, projection: { state: "not_required", ref, issues: [] } } }).status.effective_ref).toEqual(ref);
  });
});

describe("bounded resource catalog and receipts", () => {
  const cursor = { schema_version: 1, scope: global, query_digest: digest, system_inventory_digest: digest, catalog_revision: 4, offset: 1 };
  const page = { schema_version: 1, scope: global, query_digest: digest, system_inventory_digest: digest, catalog_revision: 4, offset: 0, total_count: 2, items: [descriptor()], next_cursor: cursor };
  it("returns truthful revision-bound continuation instead of silent truncation", () => {
    expect(resourceCatalogPageSchema.parse(page).next_cursor).toEqual(cursor);
    for (const invalid of [
      { ...page, next_cursor: undefined },
      { ...page, next_cursor: { ...cursor, catalog_revision: 5 } },
      { ...page, next_cursor: { ...cursor, offset: 2 } },
      { ...page, next_cursor: { ...cursor, scope: project } },
      { ...page, next_cursor: { ...cursor, query_digest: "b".repeat(64) } },
      { ...page, next_cursor: { ...cursor, system_inventory_digest: "b".repeat(64) } },
      { ...page, total_count: 1 },
      { ...page, items: Array.from({ length: 65 }, descriptor), total_count: 100 },
    ]) expect(resourceCatalogPageSchema.safeParse(invalid).success).toBe(false);
    expect(resourceCatalogPageSchema.parse({ ...page, total_count: 1, next_cursor: undefined }).items).toHaveLength(1);
  });

  const receipt = {
    schema_version: 1, operation_id: "resource_operation_001", command_digest: digest,
    catalog_revision: 4, action: "trash", resource_ref: ref, state_revision: 4,
    default_bindings: [{ ...binding, revision: 2, target: null }], committed_at: now,
    result: { saved: true, live: false, validation: "passed", projection: "not_required", enabled: false },
  };
  it("records successful deletion and default changes without requiring a live body", () => {
    expect(resourceCommitReceiptSchema.parse(receipt).result.saved).toBe(true);
    expect(resourceCommitReceiptSchema.safeParse({ ...receipt, record: null }).success).toBe(false);
    expect(resourceCommitReceiptSchema.safeParse({ ...receipt, result: { ...receipt.result, live: true } }).success).toBe(false);
    expect(resourceCommitReceiptSchema.safeParse({ ...receipt, result: { ...receipt.result, enabled: true } }).success).toBe(false);
    expect(resourceCommitReceiptSchema.safeParse({ ...receipt, command_digest: "missing" }).success).toBe(false);
  });

  it("records default-only commits without inventing content validation or enablement", () => {
    const defaultReceipt = { ...receipt, action: "set_default", resource_ref: undefined, state_revision: undefined, result: { saved: true } };
    expect(resourceCommitReceiptSchema.parse(defaultReceipt).result).toEqual({ saved: true });
    expect(resourceCommitReceiptSchema.safeParse({ ...defaultReceipt, default_bindings: [] }).success).toBe(false);
    expect(resourceCommitReceiptSchema.safeParse({ ...defaultReceipt, result: receipt.result }).success).toBe(false);
  });

  it("requires create, clone and restore success receipts to report live content", () => {
    for (const action of ["create", "clone", "restore"]) {
      expect(resourceCommitReceiptSchema.safeParse({ ...receipt, action }).success).toBe(false);
      expect(resourceCommitReceiptSchema.parse({ ...receipt, action, result: { ...receipt.result, live: true } }).action).toBe(action);
    }
  });

  it("ties change action to primary resource versus default subjects", () => {
    const base = { catalog_revision: 4, operation_id: receipt.operation_id, committed_at: now };
    expect(resourceCatalogChangeSchema.safeParse({ ...base, action: "create", default_bindings: [binding] }).success).toBe(false);
    expect(resourceCatalogChangeSchema.safeParse({ ...base, action: "set_default", resource_ref: ref, default_bindings: [] }).success).toBe(false);
    expect(resourceCatalogChangeSchema.parse({ ...base, action: "set_default", default_bindings: [binding] }).action).toBe("set_default");
    expect(resourceCatalogChangeSchema.parse({ ...base, action: "create", resource_ref: ref, default_bindings: [] }).resource_ref).toEqual(ref);
  });

  it("requires ordered bounded change commits and an exact scoped continuation", () => {
    const change = { catalog_revision: 4, operation_id: receipt.operation_id, action: "trash", resource_ref: ref, default_bindings: receipt.default_bindings, committed_at: now };
    const changes = { schema_version: 1, scope: global, system_inventory_digest: digest, after_revision: 2, through_revision: 4, catalog_revision: 5, items: [change], next_cursor: { schema_version: 1, scope: global, system_inventory_digest: digest, after_revision: 4, catalog_revision: 5 } };
    expect(resourceChangesPageSchema.parse(changes).items).toHaveLength(1);
    for (const invalid of [
      { ...changes, items: [change, change] },
      { ...changes, after_revision: 4 },
      { ...changes, next_cursor: undefined },
      { ...changes, next_cursor: { ...changes.next_cursor, after_revision: 3 } },
      { ...changes, next_cursor: { ...changes.next_cursor, system_inventory_digest: "b".repeat(64) } },
    ]) expect(resourceChangesPageSchema.safeParse(invalid).success).toBe(false);
  });
});
