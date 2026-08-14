import type { TaskIndex } from "@onepix/application";
import {
  taskRunSchema,
  type TaskId,
  type TaskRunV1,
} from "@onepix/domain";
import type {
  CredentialRef,
  ProviderConfigSnapshot,
  ProviderProfileId,
} from "@onepix/model-ports";
import {
  createProfileFromTemplate,
  createProviderConfigSnapshot,
} from "@onepix/provider-adapters";
import { describe, expect, it } from "vitest";

import { ProviderRetainedReferenceIndex } from
  "../src/utility/provider/profile-references.js";

const PROFILE_ID =
  "provider_profile_01j00000000000000000000000" as ProviderProfileId;
const OTHER_PROFILE_ID =
  "provider_profile_01j00000000000000000000001" as ProviderProfileId;
const CREDENTIAL_REF =
  "credential_01j00000000000000000000000" as CredentialRef;
const TASK_ID = "task_retained_provider" as TaskId;
const ACTIVE_TASK_ID = "task_active_provider" as TaskId;

const PROFILE = {
  ...createProfileFromTemplate({
    alias: "Production",
    profile_id: PROFILE_ID,
    template_id: "openai-compatible",
  }),
  credential_ref: CREDENTIAL_REF,
};
const SNAPSHOT = createProviderConfigSnapshot({
  defaults: {},
  profiles: [PROFILE],
  revision: 1,
  schema_version: 4,
});

function run(taskId: TaskId, status: TaskRunV1["status"]): TaskRunV1 {
  return taskRunSchema.parse({
    created_at: "2026-08-15T00:00:00.000Z",
    pipeline_id: "standard",
    pipeline_version: "1.0.0",
    schema_version: 1,
    status,
    task_id: taskId,
    updated_at: "2026-08-15T00:00:00.000Z",
  });
}

function indexHarness(options: {
  readonly load?: (taskId: TaskId) => Promise<ProviderConfigSnapshot | undefined>;
  readonly runs?: readonly TaskRunV1[];
}) {
  const loaded: TaskId[] = [];
  const tasks: TaskIndex = {
    async list() {
      return options.runs ?? [];
    },
    async put() {},
    async remove() {},
  };
  const references = new ProviderRetainedReferenceIndex({
    snapshots: {
      async loadForTask(taskId: TaskId) {
        loaded.push(taskId);
        return options.load?.(taskId) ?? SNAPSHOT;
      },
    },
    tasks,
  });
  return { loaded, references };
}

describe("ProviderRetainedReferenceIndex", () => {
  it("unions runtime-active and recoverable tasks and stops on exact references", async () => {
    const harness = indexHarness({
      runs: [
        run("task_completed" as TaskId, "completed"),
        run(TASK_ID, "interrupted"),
      ],
    });

    await expect(harness.references.hasProfileReferences(
      PROFILE_ID,
      [ACTIVE_TASK_ID],
    )).resolves.toBe(true);
    await expect(harness.references.hasCredentialReferences(
      CREDENTIAL_REF,
      [ACTIVE_TASK_ID],
    )).resolves.toBe(true);
    expect(harness.loaded).not.toContain("task_completed");
    expect(harness.loaded.length).toBeLessThanOrEqual(2);
  });

  it.each(["pending", "running", "failed", "interrupted"] as const)(
    "retains %s task snapshots and excludes only completed/cancelled",
    async (status) => {
      const retained = indexHarness({ runs: [run(TASK_ID, status)] });
      await expect(retained.references.hasProfileReferences(PROFILE_ID, []))
        .resolves.toBe(true);

      for (const terminal of ["completed", "cancelled"] as const) {
        const ignored = indexHarness({ runs: [run(TASK_ID, terminal)] });
        await expect(ignored.references.hasProfileReferences(PROFILE_ID, []))
          .resolves.toBe(false);
        expect(ignored.loaded).toEqual([]);
      }
    },
  );

  it("fails closed on corrupt index, missing snapshots, and unreadable snapshots", async () => {
    const corruptIndex = new ProviderRetainedReferenceIndex({
      snapshots: { async loadForTask() { return SNAPSHOT; } },
      tasks: {
        async list() { throw new Error("/private/tasks/index.json"); },
        async put() {},
        async remove() {},
      },
    });
    await expect(corruptIndex.hasProfileReferences(OTHER_PROFILE_ID, []))
      .resolves.toBe(true);

    const unknownStatus = indexHarness({
      runs: [{ ...run(TASK_ID, "failed"), status: "future" } as never],
    });
    await expect(unknownStatus.references.hasProfileReferences(
      OTHER_PROFILE_ID,
      [],
    )).resolves.toBe(true);
    expect(unknownStatus.loaded).toEqual([]);

    const missing = indexHarness({
      load: async () => undefined,
      runs: [run(TASK_ID, "interrupted")],
    });
    await expect(missing.references.hasProfileReferences(OTHER_PROFILE_ID, []))
      .resolves.toBe(true);

    const unreadable = indexHarness({
      load: async () => { throw new Error("retained-secret /private/task"); },
      runs: [run(TASK_ID, "failed")],
    });
    await expect(unreadable.references.hasCredentialReferences(
      "credential_01j00000000000000000000009" as CredentialRef,
      [],
    )).resolves.toBe(true);
  });
});
