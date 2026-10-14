import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createResourceOwnerSchemas, resourceHistoryPageSchema, resourceLifecycleIntentSchema, type ResourceOwnerCommit } from "../src/resources/contracts.js";

const identity = { kind: "memory", id: "preference.pace", scope: { kind: "global" } } as const;
const fields = { name: "节奏偏好", summary: "偏好简洁节奏", applicability: { stages: ["script"], tags: [], languages: ["zh"], condition: "常规内容" } };
const schemas = createResourceOwnerSchemas(z.object({ preference: z.string().min(1), evidence: z.array(z.string()) }).strict());
const create = { schema_version: 1, action: "create", identity, fields, body: { preference: "句子简短", evidence: ["用户明确要求"] }, reason: "保存复用偏好" };

describe("typed resource owner inputs", () => {
  it("accepts only the owner's typed content and snapshots nested content", () => {
    const parsed = schemas.create.parse(create);
    expect(parsed.body.preference).toBe("句子简短");
    const mutable = structuredClone(create);
    const detached = schemas.create.parse(mutable);
    mutable.body.evidence.push("late mutation");
    expect(detached.body.evidence).toEqual(["用户明确要求"]);
    for (const body of [{ content: "untyped blob" }, { preference: "", evidence: [] }, { ...create.body, execute: "/bin/sh" }]) {
      expect(schemas.create.safeParse({ ...create, body }).success).toBe(false);
    }
  });

  it("excludes host authority from model create/update intent and requires update CAS", () => {
    for (const extra of [{ actor: "system" }, { origin: "system" }, { system_protected: false }, { allowed_operations: ["update"] }, { operation_id: "forged" }, { grant: {} }]) {
      expect(schemas.create.safeParse({ ...create, ...extra }).success).toBe(false);
    }
    const update = { ...create, action: "update", expected_revision: 3 };
    expect(schemas.update.parse(update).expected_revision).toBe(3);
    expect(schemas.update.safeParse({ ...update, expected_revision: undefined }).success).toBe(false);
    expect(schemas.update.safeParse({ ...update, expected_revision: null }).success).toBe(false);
    expect(schemas.update.safeParse({ ...update, patch: [{ op: "replace", path: "/origin", value: "user" }] }).success).toBe(false);
  });

  it("uses explicit typed clone, trash, restore, validation and enable intents", () => {
    for (const action of ["trash", "restore", "validate"] as const) {
      expect(resourceLifecycleIntentSchema.parse({ schema_version: 1, action, identity, expected_revision: 2, expected_state_revision: 4, reason: "整理资源" }).action).toBe(action);
    }
    expect(resourceLifecycleIntentSchema.parse({ schema_version: 1, action: "set_enabled", identity, expected_revision: 2, expected_state_revision: 4, enabled: true, reason: "校验通过后启用" }).action).toBe("set_enabled");
    expect(resourceLifecycleIntentSchema.safeParse({ schema_version: 1, action: "trash", identity, expected_revision: 2, expected_state_revision: 4, reason: "整理资源", cascade: true }).success).toBe(false);
    const source = { ...identity, revision: 2, digest: "a".repeat(64) };
    const clone = { schema_version: 1, action: "clone", source, identity: { ...identity, id: "preference.pace.copy" }, reason: "保留原件并改进" };
    expect(resourceLifecycleIntentSchema.parse(clone).action).toBe("clone");
    expect(resourceLifecycleIntentSchema.safeParse({ ...clone, identity }).success).toBe(false);
    expect(resourceLifecycleIntentSchema.safeParse({ ...clone, identity: { ...identity, scope: { kind: "project", project_id: `project_${"a".repeat(26)}` } } }).success).toBe(false);
  });

  it("binds host content/state commits to exact revisions, action and status identity", () => {
    const ref = { ...identity, revision: 0, digest: "a".repeat(64) };
    const status = { lifecycle: "live", requested_enabled: false, effective_ref: null, validation: { state: "unverified", ref, issues: [] }, projection: { state: "not_required", ref, issues: [] } };
    const content = { metadata: { schema_version: 1, ref, ...fields, origin: "agent", dependencies: [], created_at: "2026-09-07T00:00:00Z", updated_at: "2026-09-07T00:00:00Z" }, body: create.body };
    const state = { ref, state_revision: 0, status };
    const primary = { kind: "content", expected_revision: null, expected_state_revision: null, content, state };
    const commit = { schema_version: 1, action: "create", primary, default_changes: [] };
    const typed: ResourceOwnerCommit<{ preference: string; evidence: string[] }> = schemas.commit.parse(commit);
    expect(typed.primary?.kind).toBe("content");
    for (const invalid of [
      { ...commit, action: "trash" },
      { ...commit, primary: { ...primary, state: { ...state, state_revision: 1 } } },
      { ...commit, primary: { ...primary, state: { ...state, status: { ...status, validation: { ...status.validation, ref: { ...ref, id: "another" } } } } } },
      { ...commit, primary: { ...primary, expected_revision: 0 } },
      { ...commit, primary: { ...primary, state: { ...state, status: { ...status, lifecycle: "trashed" } } } },
    ]) expect(schemas.commit.safeParse(invalid).success).toBe(false);
    const trash = { ...commit, action: "trash", primary: { kind: "state", expected_revision: 0, expected_state_revision: 0, state: { ...state, state_revision: 1, status: { ...status, lifecycle: "trashed" } } } };
    expect(schemas.commit.parse(trash).primary?.state.ref).toEqual(ref);
  });

  it("bounds history to one exact identity and a truthful head-bound cursor", () => {
    const ref = { ...identity, revision: 0, digest: "a".repeat(64) };
    const cursor = { schema_version: 1, identity, head_revision: 1, offset: 1 };
    const page = { schema_version: 1, identity, head_revision: 1, offset: 0, total_count: 2, items: [ref], next_cursor: cursor };
    expect(resourceHistoryPageSchema.parse(page).next_cursor).toEqual(cursor);
    for (const invalid of [
      { ...page, next_cursor: undefined },
      { ...page, next_cursor: { ...cursor, head_revision: 2 } },
      { ...page, items: [{ ...ref, id: "another" }] },
      { ...page, items: [ref, ref], total_count: 2, next_cursor: undefined },
    ]) expect(resourceHistoryPageSchema.safeParse(invalid).success).toBe(false);
  });
});
it("admits a genuine settings resource preparation trigger without a manufactured pipeline", async () => {
 const {systemStylePreparationSchema}=await import("../src/system-style-preparation.js");
 const ref={kind:"style",id:"onepix-neutral",scope:{kind:"global"},revision:0,digest:"a".repeat(64)};
 const context={actor:"user",task_scope:{kind:"global"},allow_global:true,operation_id:"resource_operation_settings_prepare",timestamp:"2026-09-30T00:00:00Z"};
 const trigger={kind:"settings",request_id:"task_resource_request_original",context,action:{kind:"prepare_system",ref}};
 const control={schema_version:1,availability:{binding:{ref,policy_key:"b".repeat(64)},context:{...context,actor:"system"},admission_digest:"c".repeat(64)},first_trigger:trigger,policy:"system-style-representative-v1",lifetime_ms:240000};
 expect(systemStylePreparationSchema.safeParse(control).success).toBe(true);
 expect(systemStylePreparationSchema.safeParse({...control,first_trigger:{...trigger,context:{...context,actor:"agent"}}}).success).toBe(false);
 expect(systemStylePreparationSchema.safeParse({...control,first_trigger:{...trigger,action:{kind:"prepare_system",ref:{...ref,digest:"d".repeat(64)}}}}).success).toBe(false);
});
