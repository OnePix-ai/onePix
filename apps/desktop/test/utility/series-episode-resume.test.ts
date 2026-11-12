import { expect, it, vi } from "vitest";
import type { CreationAdmissionV2 } from "@onepix/agent-contracts";
import type { SeriesRunJournalV1, SeriesRunNodeV1 } from "@onepix/domain";
import { seriesProductionFixture } from "../../../../packages/application/test/series-production-fixture.js";
import { NativeSeriesEpisodeResume } from "../../../../packages/node-engine/src/internal/utility/series/episode-resume.js";
import type { NativeSeriesHost } from "../../../../packages/node-engine/src/internal/utility/series/host.js";

const signal = new AbortController().signal;

async function fixture(childStatus: "failed" | "completed" = "failed") {
  const { input } = await seriesProductionFixture();
  const root = {
    task_id: `task_${"r".repeat(26)}`, task_session_id: `task_session_${"r".repeat(26)}`,
    operation_id: "original_root", identity_digest: "a".repeat(64),
    project_id: input.manifest.project_id, source: { kind: "direct" }, document: { id: "original_work", revision: 0 },
    request: { schema_version: 1, pipeline_id: "series-production", pipeline_version: "1.0.0", input: { ...input,
      recovery: { schema_version: 1, original_task_id: `task_${"o".repeat(26)}`,
        approval: { schema_version: 1, task_id: `task_${"o".repeat(26)}`, id: `res_${"a".repeat(26)}`, digest: "b".repeat(64) } },
    } },
  } as unknown as CreationAdmissionV2;
  const taskId = `task_${"c".repeat(26)}`;
  const plan = { schema_version: 1 as const, task_id: root.task_id, id: `res_${"p".repeat(26)}`, digest: "c".repeat(64) };
  const child = { task_id: taskId, task_session_id: `task_session_${"c".repeat(26)}`, operation_id: "original_child",
    series_parent: { task_id: root.task_id, operation_id: root.operation_id, identity_digest: root.identity_digest, node_id: "episode_E2", plan } } as CreationAdmissionV2;
  const node = { id: "episode_E2", episode_id: "E2", pipeline_id: "short-drama", task_id: taskId, task_session_id: child.task_session_id,
    operation_id: child.operation_id, plan, status: "dispatched", cancel_requested: false } as SeriesRunNodeV1;
  const journal = { root: { task_id: root.task_id, operation_id: root.operation_id, identity_digest: root.identity_digest },
    project_id: root.project_id, active_media_node: node.id, cancelled: false, cancelled_episode_ids: [], nodes: [node] } as unknown as SeriesRunJournalV1;
  const order: string[] = [];
  const reconcile = vi.fn(async (_child: CreationAdmissionV2, _active: AbortSignal) => { order.push("publication"); return true; });
  const entry = {
    originalAdmission: async (id: string) => id === taskId ? child : root,
    sessions: { get: async (id: string) => id === child.task_session_id
      ? { operations: [{ id: child.operation_id, status: "succeeded" }], receipts: [] }
      : { document: root.document, session: { phase: "working" }, operations: [{ id: root.operation_id, capability: "series-production", status: "running" }] } },
    dependencies: { tasks: { loadRun: async () => ({ status: childStatus }) }, ownership: {
      withSession: async (id: string, active: AbortSignal, operation: (active: AbortSignal) => Promise<void>) => {
        expect(id).toBe(child.task_session_id); order.push("session"); await operation(active);
      },
      withTask: async (id: string, active: AbortSignal, operation: (active: AbortSignal) => Promise<void>) => {
        expect(id).toBe(child.task_id); order.push("task"); await operation(active);
      },
    } },
  };
  const host = { authorize: async () => {}, authority: { resolve: async () => root }, options: {
    entry: () => entry, intents: { load: async () => ({ state: "retained" }) },
    recovery: () => ({ approved: async () => ({}) }), publicationRecovery: () => ({ recover: reconcile }),
  } } as unknown as NativeSeriesHost;
  const owner = new NativeSeriesEpisodeResume(host, { load: async () => journal });
  return { root, child, node, reconcile, order, owner };
}

it("reconciles the reserved publication under child ownership before resuming the original root", async () => {
  const { root, child, owner, order, reconcile } = await fixture();
  expect(await owner.assertPublicationReservation(child, signal)).toBeUndefined();
  reconcile.mockImplementationOnce(async (candidate, active) => {
    expect(await owner.assertPublicationReservation(candidate, active)).toEqual(root);
    order.push("publication");
    return true;
  });
  await owner.run(root, signal, async () => { expect(owner.active(root)).toBe(true); order.push("kernel"); });
  expect(order).toEqual(["session", "task", "publication", "kernel"]);
  expect(owner.active(root)).toBe(false);
});

it("holds the root checkpoint when the original reserved publication cannot be reconciled", async () => {
  const { root, owner, reconcile } = await fixture();
  reconcile.mockResolvedValueOnce(false);
  const resume = vi.fn(async () => {});
  await expect(owner.run(root, signal, resume)).rejects.toThrow("series_reserved_publication_recovery_required");
  expect(resume).not.toHaveBeenCalled();
});

it("recovers a completed reserved episode whose successful operation still has no adoption receipt", async () => {
  const { root, child, owner, reconcile, order } = await fixture("completed");
  await owner.run(root, signal, async () => { order.push("kernel"); });
  expect(reconcile).toHaveBeenCalledWith(child, signal);
  expect(order).toEqual(["session", "task", "publication", "kernel"]);
});
