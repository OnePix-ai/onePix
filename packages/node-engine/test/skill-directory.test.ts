import { expect, it, vi } from "vitest";
import { creationManagedResourceDirectorySchema } from "@onepix/agent-contracts";
import type { ResourceRevisionRef } from "@onepix/domain";
import { readCreationManagedResourceDirectory } from "../src/internal/utility/resources/creation-resource-discovery.js";

const project = { kind: "project", project_id: `project_${"p".repeat(26)}` } as const;
const access = { actor: "agent", task_scope: project, allow_global: true } as const;
const shared = { id: "scene_notes.v2", kind: "skill", scope: { kind: "global" }, revision: 2, digest: "b".repeat(64) } as const;
const local = { ...shared, scope: project, digest: "c".repeat(64) } as const;
const signal = new AbortController().signal;
type Sources = Parameters<typeof readCreationManagedResourceDirectory>[0];
function fixture(enabled = true, target?: typeof shared | null) {
  const items = [shared, local].map((ref: ResourceRevisionRef) => ({
    ref, name: "Continuity", summary: "Plan moving shots",
    applicability: { stages: [], condition: ref === shared ? "Global" : "Project" },
    status: { lifecycle: "live", requested_enabled: ref === shared || enabled, effective_ref: ref,
      validation: { state: "passed" }, projection: { state: "ready" } },
  }));
  const list = vi.fn(async () => ({ status: "ok", value: { items, total_count: 2 } }));
  const getDefault = vi.fn(async (_access: unknown, slot: object) => ({ status: "ok", value: target === undefined ? undefined :
    { ...slot, target, revision: 1, schema_version: 1, updated_at: "2026-10-01T00:00:00Z" } }));
  const sources = { catalog: { list, getDefault }, repositories: {} } as unknown as Sources;
  return { sources, list, getDefault };
}

it("recommends only the eligible project override on this page without losing explicit access or loading bodies", async () => {
  const { sources, list, getDefault } = fixture();
  const page = await readCreationManagedResourceDirectory(sources, access, signal, { kinds: ["skill"] });
  expect(page.items).toMatchObject([
    { ready: true, automatic_candidate: false, candidate_reason: "skill_shadowed", managed_reference: { ref: shared } },
    { ready: true, automatic_candidate: true, when_to_use: "Project", managed_reference: { ref: local } },
  ]);
  expect(page.items[0]).not.toHaveProperty("when_to_use");
  expect(list).toHaveBeenCalledOnce();
  expect(getDefault).toHaveBeenCalledTimes(4);
  const pinned = await readCreationManagedResourceDirectory(sources, access, signal, {
    kinds: ["skill"], selections: { skills: [local, shared], knowledge: [] },
  });
  expect(pinned.items.map(item => item.automatic_candidate)).toEqual([true, true]);
});

it("preserves explicit-null suppression and user defaults, and ignores disabled overrides", async () => {
  const read = async (sources: Sources) =>
    (await readCreationManagedResourceDirectory(sources, access, signal, { kinds: ["skill"] })).items;
  expect((await read(fixture(false).sources)).map(item => item.candidate_reason)).toEqual(["eligible", "not_ready"]);
  expect((await read(fixture(true, shared).sources)).map(item => item.candidate_reason)).toEqual(["eligible", "skill_shadowed"]);
  const disabled = await read(fixture(true, null).sources);
  expect(disabled.every(item => item.candidate_reason === "automatic_context_suppressed" && !("when_to_use" in item))).toBe(true);
});

it("rejects out-of-scope inputs before exposing skill metadata", async () => {
  const { sources } = fixture();
  await expect(readCreationManagedResourceDirectory(sources, { ...access, allow_global: false }, signal, { kinds: ["skill"] })).rejects.toThrow();
  const other = { ...access, task_scope: { ...project, project_id: `project_${"a".repeat(26)}` } };
  await expect(readCreationManagedResourceDirectory(sources, other, signal, { kinds: ["skill"] })).rejects.toThrow();
});

it("restricts routing hints and shadowing to eligible and ready skills respectively", async () => {
  const page = await readCreationManagedResourceDirectory(fixture().sources, access, signal, { kinds: ["skill"] });
  const invalid = [
    { ...page.items[0], when_to_use: "hidden" },
    { ...page.items[0], ready: false },
    { ...page.items[0], managed_reference: { kind: "resource", ref: { ...shared, kind: "knowledge" } } },
    { ...page.items[1], managed_reference: { kind: "resource", ref: { ...shared, kind: "knowledge" } } },
  ];
  for (const item of invalid) {
    expect(creationManagedResourceDirectorySchema.safeParse({ ...page, items: [item, page.items[1]] }).success).toBe(false);
  }
});

it("drops optional hints before dropping exact references or exceeding the discovery budget", async () => {
  const { list, sources } = fixture();
  const base = (await list()).value.items[0]!;
  const items = Array.from({ length: 16 }, (_, index) => {
    const ref = { ...base.ref, id: `long-${index}` };
    return { ...base, ref, status: { ...base.status, effective_ref: ref }, summary: "s".repeat(2048),
      applicability: { ...base.applicability, condition: "\t".repeat(2048) } };
  });
  list.mockResolvedValue({ status: "ok", value: { items, total_count: 16 } });
  const page = await readCreationManagedResourceDirectory(sources, access, signal, { kinds: ["skill"] });
  expect(page.items).toHaveLength(16);
  expect(page.items.every(item => item.automatic_candidate && !("when_to_use" in item))).toBe(true);
});
