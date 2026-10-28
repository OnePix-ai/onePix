import { afterEach, expect, it, vi } from "vitest";
import { TypedResourceOwner, type TypedResourceOwnerDependencies } from "@onepix/application";
import { resourceDefaultBindingSchema, resourceStateSchema, type StyleSourceBody } from "@onepix/domain";
import { FileResourceCommitStore } from "../../../../packages/persistence/src/resource-commit-store.js";
import { refreshBuiltinStyleDefaults, refreshedBuiltinStyleDefaults } from "../../../../packages/node-engine/src/internal/utility/resources/refresh-style-defaults.js";
import { source } from "../../../../packages/resources/test/style-profile-fixture.js";

afterEach(() => vi.restoreAllMocks());
const current = { ...source().metadata, origin: "system" as const, ref: { ...source().metadata.ref, id: "onepix-neutral", revision: 3 } };
const state = resourceStateSchema.parse({ ref: current.ref, state_revision: 0, status: { lifecycle: "live", requested_enabled: true, effective_ref: current.ref, validation: { ref: current.ref, state: "passed", issues: [] }, projection: { ref: current.ref, state: "not_required", issues: [] } } });
const header = { metadata: current, state };
const binding = resourceDefaultBindingSchema.parse({ schema_version: 1, kind: "style", purpose: "creation", scope: { kind: "global" }, target: { ...current.ref, revision: 2, digest: "b".repeat(64) }, revision: 7, updated_at: "2026-10-27T00:00:00Z" });

it("refreshes stale global/project built-in defaults while preserving explicit suppression and custom defaults", () => {
  const project = { ...binding, scope: { kind: "project" as const, project_id: `project_${"a".repeat(26)}` } };
  const values = [binding, project, { ...binding, target: null }, { ...binding, target: { ...binding.target!, id: "custom-style" } }];
  expect(refreshedBuiltinStyleDefaults(values, [header])).toEqual([{ binding, target: current.ref }, { binding: project, target: current.ref }]);
  expect(refreshedBuiltinStyleDefaults([{ ...binding, target: current.ref }], [header])).toEqual([]);
  expect(refreshedBuiltinStyleDefaults([binding], [{ ...header, state: { ...state, status: { ...state.status, requested_enabled: false } } }])).toEqual([]);
});

it("updates only the original default slot using CAS and an independently authorized host mutation", async () => {
  vi.spyOn(FileResourceCommitStore.prototype, "readSnapshot").mockResolvedValue({ defaults: new Map([["original", binding]]) } as never);
  const mutate = vi.spyOn(TypedResourceOwner.prototype, "mutate").mockResolvedValue({ status: "ok", value: {} } as never);
  const options = { root: "/unused", headers: [header], dependencies: {} as TypedResourceOwnerDependencies<StyleSourceBody>, now: () => "2026-10-28T00:00:00Z" };
  await refreshBuiltinStyleDefaults(options);
  expect(mutate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ actor: "system", task_scope: binding.scope, allow_global_write: true }), expect.objectContaining({ action: "set_default", change: { slot: { kind: "style", scope: binding.scope, purpose: "creation" }, expected_revision: 7, target: current.ref } }));
  const operation = mutate.mock.calls[0]![0].operation_id;
  mutate.mockResolvedValue({ status: "error", error: { code: "revision_conflict" } } as never);
  await expect(refreshBuiltinStyleDefaults(options)).resolves.toBeUndefined();
  expect(mutate.mock.calls[1]![0].operation_id).toBe(operation);
  mutate.mockResolvedValue({ status: "error", error: { code: "recovery_required" } } as never);
  await expect(refreshBuiltinStyleDefaults(options)).rejects.toThrow("builtin_style_default_refresh_recovery_required");
});
