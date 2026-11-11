import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { canonicalCreationValue, TypedResourceOwner, type ResourceResult, type ResourceMutationContext } from "@onepix/application";
import type { ResourceScope, ResourceRevisionRef } from "@onepix/domain";
import { FileResourceCatalog, FileResourceOwnerRepository, FileResourceIntentAdmissionStore } from "@onepix/persistence";
import * as library from "../src/index.js";
const roots: string[] = [];
const globalScope = { kind: "global" } as const;
const projectScope = { kind: "project", project_id: `project_${"p".repeat(26)}` } as const;
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
function value<T>(result: ResourceResult<T>): T { expect(result.status, JSON.stringify(result)).toBe("ok"); if (result.status !== "ok") throw Error(JSON.stringify(result.error)); return result.value; }
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "onepix-resource-selection-")); roots.push(root); let sequence = 0;
  const context = (task_scope: ResourceScope = globalScope): ResourceMutationContext => ({ actor: "user", task_scope, allow_global: true, operation_id: `resource_operation_selection_${++sequence}`, timestamp: "2026-09-09T04:00:00Z" });
  const body = z.object({ guidance: z.string() }).strict();
  const isSystemId = () => false;
  const kind = "style" as const;
  const repository = new FileResourceOwnerRepository({ root, kind, body, isSystemId });
  const admissions = new FileResourceIntentAdmissionStore({ root, kind, body, isSystemId });
  const owner = new TypedResourceOwner({
    repository, admissions, isSystemId,
    digests: { digest: async input => createHash("sha256").update(canonicalCreationValue(input)).digest("hex") },
  }, {
    kind, body,
    projectionRequired: () => false,
    prepare: async (_context, _identity, value) => ({ body: value, dependencies: [] }),
    validate: async (_context, revision) => revision.body.guidance === "Use different subtitles."
      ? { state: "failed", issues: ["Style validation failed"] }
      : { state: "passed", issues: [] },
  });
  const catalog = new FileResourceCatalog({ root, system: async () => [], describe: library.describeResource });
  const save = async (id: string, scope: ResourceScope = globalScope, actor: "user" | "agent" = "user", content = "以后使用简洁字幕。") => {
    const identity = { kind: "style" as const, id, scope }, access = context(scope);
    const old = value(await owner.get(access, identity));
    value(await owner.mutate({ ...access, actor, ...(actor === "agent" ? { allow_global_write: true } : {}) }, { schema_version: 1, action: old ? "update" : "create", identity, ...(old ? { expected_revision: old.state.ref.revision } : {}), fields: { name: id, summary: "Subtitle preference", applicability: { stages: [], tags: [], languages: [], condition: "Subtitles" } }, body: { guidance: content }, reason: "Save original preference" }));
    const current = value(await owner.get(access, identity))!;
    value(await owner.mutate(context(scope), { schema_version: 1, action: "validate", identity, expected_revision: current.state.ref.revision, expected_state_revision: current.state.state_revision, reason: "Verify original user save" }));
    return value(await owner.get(access, identity))!;
  };
  const setDefault = async (scope: ResourceScope, target: ResourceRevisionRef | null) => {
    const slot = { kind: "style" as const, scope, purpose: "video" }, access = context(scope), current = value(await catalog.getDefault(access, slot));
    value(await owner.mutate(access, { schema_version: 1, action: "set_default", change: { slot, expected_revision: current?.revision ?? null, target }, reason: "Choose the exact default" }));
  };
  const resolver = () => new library.ResourceSelectionResolver({ catalog, owners: { style: owner } });
  return { context, owner, catalog, save, setDefault, resolver };
}
const byDefault = { kind: "default", resource_kind: "style", purpose: "video" } as const;
it("selects the real exact effective default and preserves its original binding", async () => {
  const f = await fixture(), saved = await f.save("preference"), ref = saved.state.status.effective_ref!;
  await f.setDefault(globalScope, ref);
  const selected = value(await f.resolver().resolve(f.context(), byDefault))!;
  expect(selected.ref).toEqual(ref);
  expect(selected.from).toMatchObject({ kind: "default", binding: { target: ref, scope: globalScope, revision: 0 } });
  selected.ref.digest = "f".repeat(64);
  expect(value(await f.resolver().resolve(f.context(), byDefault))?.ref).toEqual(ref);
});
it("uses project override, global fallback and an explicit null without confusing same IDs", async () => {
  const f = await fixture(), global = await f.save("preference"), local = await f.save("preference", projectScope);
  await f.setDefault(globalScope, global.state.ref);
  expect(value(await f.resolver().resolve(f.context(projectScope), byDefault))?.ref).toEqual(global.state.ref);
  await f.setDefault(projectScope, local.state.ref);
  expect(value(await f.resolver().resolve(f.context(projectScope), byDefault))?.ref).toEqual(local.state.ref);
  await f.setDefault(projectScope, null);
  expect(value(await f.resolver().resolve(f.context(projectScope), byDefault))).toBeUndefined();
});
it("retains last-good after a failed edit, while rejecting an exact candidate or another scope", async () => {
  const f = await fixture(), original = await f.save("preference");
  await f.setDefault(globalScope, original.state.ref);
  const changed = await f.save("preference", globalScope, "agent", "Use different subtitles.");
  expect(changed.state.status.validation.state).toBe("failed");
  expect(value(await f.resolver().resolve(f.context(), byDefault))?.ref).toEqual(original.state.ref);
  expect(await f.resolver().resolve(f.context(), { kind: "exact", ref: changed.state.ref })).toMatchObject({ status: "error", error: { code: "revision_conflict" } });
  const local = await f.save("private", projectScope);
  expect(await f.resolver().resolve(f.context(), { kind: "exact", ref: local.state.ref })).toMatchObject({ status: "error", error: { code: "scope_denied" } });
  expect(await f.resolver().resolve(f.context(), { kind: "exact", ref: { ...original.state.ref, id: "missing" } })).toMatchObject({ status: "error", error: { code: "not_found" } });
});
it("detects a new project override while resolving global fallback", async () => {
  const f = await fixture(), global = await f.save("global"), local = await f.save("local", projectScope);
  await f.setDefault(globalScope, global.state.ref);
  let reads = 0;
  const resolver = new library.ResourceSelectionResolver({ owners: { style: f.owner }, catalog: { getDefault: async (context, slot) => {
    const result = await f.catalog.getDefault(context, slot);
    if (++reads === 2) await f.setDefault(projectScope, local.state.ref);
    return result;
  } } });
  expect(await resolver.resolve(f.context(projectScope), byDefault)).toMatchObject({ status: "error", error: { code: "revision_conflict" } });
  expect(value(await f.resolver().resolve(f.context(projectScope), byDefault))?.ref).toEqual(local.state.ref);
});
it("detects changes to an existing default and does not adopt the replacement in the same call", async () => {
  const f = await fixture(), first = await f.save("first"), second = await f.save("second");
  await f.setDefault(globalScope, first.state.ref); let reads = 0;
  const resolver = new library.ResourceSelectionResolver({ owners: { style: f.owner }, catalog: { getDefault: async (context, slot) => {
    const result = await f.catalog.getDefault(context, slot);
    if (++reads === 1) await f.setDefault(globalScope, second.state.ref);
    return result;
  } } });
  expect(await resolver.resolve(f.context(), byDefault)).toMatchObject({ status: "error", error: { code: "revision_conflict" } });
});
it("rechecks actual enablement after the initial owner read", async () => {
  const f = await fixture(), current = await f.save("preference"); let reads = 0;
  const resolver = new library.ResourceSelectionResolver({ catalog: f.catalog, owners: { style: { get: async (context, identity) => {
    const result = await f.owner.get(context, identity);
    if (++reads === 1) value(await f.owner.mutate(f.context(), { schema_version: 1, action: "set_enabled", identity, expected_revision: current.state.ref.revision, expected_state_revision: current.state.state_revision, enabled: false, reason: "Stop using this preference" }));
    return result;
  } } } });
  expect(await resolver.resolve(f.context(), { kind: "exact", ref: current.state.ref })).toMatchObject({ status: "error", error: { code: "revision_conflict" } });
});
it("does not consult global defaults without access, and rejects a default owner returning another slot", async () => {
  const f = await fixture(), global = await f.save("preference"); await f.setDefault(globalScope, global.state.ref);
  const queried: ResourceScope[] = [];
  const resolver = new library.ResourceSelectionResolver({ owners: { style: f.owner }, catalog: { getDefault: async (context, slot) => { queried.push(slot.scope); return f.catalog.getDefault(context, slot); } } });
  expect(value(await resolver.resolve({ ...f.context(projectScope), allow_global: false }, byDefault))).toBeUndefined();
  expect(queried.every(scope => scope.kind === "project")).toBe(true);
  const misbound = new library.ResourceSelectionResolver({ owners: { style: f.owner }, catalog: { getDefault: context => f.catalog.getDefault(context, { kind: "style", scope: globalScope, purpose: "video" }) } });
  expect(await misbound.resolve(f.context(projectScope), byDefault)).toMatchObject({ status: "error", error: { code: "validation_failed" } });
});
it("rejects malformed null default output instead of treating it as an absent binding", async () => {
  const f = await fixture(), saved = await f.save("preference"); await f.setDefault(globalScope, saved.state.ref);
  const resolver = new library.ResourceSelectionResolver({ owners: { style: f.owner }, catalog: { getDefault: async (context, slot) => {
    const actual = await f.catalog.getDefault(context, slot);
    return { ...actual, value: null } as never;
  } } });
  expect(await resolver.resolve(f.context(projectScope), byDefault)).toMatchObject({ status: "error", error: { code: "validation_failed" } });
});
it("observes an exact unready choice without effects and rechecks absence and deliberate null after preparation", async () => {
  const f = await fixture(), global = await f.save("global"), local = await f.save("local", projectScope);
  await f.setDefault(globalScope, global.state.ref);
  const resolver = f.resolver();
  const observed = value(await resolver.observe(f.context(projectScope), byDefault));
  expect(observed.selection?.ref).toEqual(global.state.ref);
  expect(observed.observations).toHaveLength(2);
  await f.setDefault(projectScope, null);
  expect(await resolver.recheck(f.context(projectScope), observed)).toMatchObject({status:"error",error:{code:"revision_conflict"}});
  const suppressed = value(await resolver.observe(f.context(projectScope), byDefault));
  expect(suppressed.selection).toBeUndefined(); expect(suppressed.automatic_context_suppressed).toBe(true);
  expect(suppressed.observations).toHaveLength(1);
  const exact = value(await resolver.observe(f.context(projectScope), {kind:"exact",ref:{...local.state.ref,digest:"f".repeat(64)}}));
  expect(exact.selection?.ref.digest).toBe("f".repeat(64));
  expect(exact.observations).toEqual([]);
  expect(await resolver.resolve(f.context(projectScope), {kind:"exact",ref:exact.selection!.ref})).toMatchObject({status:"error",error:{code:"revision_conflict"}});
});
