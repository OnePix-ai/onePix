import { describe, expect, it } from "vitest";

import type {
  PipelineRequestV1,
  TaskId,
} from "@onepix/domain";
import type {
  ProviderConfigSnapshot,
  ProviderRegistryLease,
  TextGenerationPort,
} from "@onepix/model-ports";
import { textGenerationResultSchema } from "@onepix/model-ports";
import { createProviderConfigSnapshot } from "@onepix/provider-adapters";

import {
  UtilityPipelineExecutionAdapter,
} from "../../apps/desktop/src/utility/runtime.js";

const REQUEST: PipelineRequestV1 = {
  input: { mode: "fixed", schema_version: 1, text: "Pinned provider." },
  pipeline_id: "standard",
  pipeline_version: "1.0.0",
  schema_version: 1,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function snapshot(revision: number): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({
    defaults: {},
    profiles: [],
    revision,
    schema_version: 1,
  });
}

describe("Standard Provider snapshot integration", () => {
  it("keeps task A on snapshot A while task B starts on snapshot B", async () => {
    const firstProviderCall = {
      release: deferred<void>(),
      started: deferred<void>(),
    };
    const calls = new Map<TaskId, string[]>();
    const persisted: string[] = [];
    const removed: TaskId[] = [];
    const snapshotA = snapshot(101);
    const snapshotB = snapshot(102);
    const leaseA = lease(snapshotA, async (request, _signal) => {
      calls.set(request.task_id, [
        ...(calls.get(request.task_id) ?? []),
        snapshotA.snapshot_id,
      ]);
      firstProviderCall.started.resolve();
      await firstProviderCall.release.promise;
      return textResult(request.response_format, "A");
    });
    const leaseB = lease(snapshotB, async (request, _signal) => {
      calls.set(request.task_id, [
        ...(calls.get(request.task_id) ?? []),
        snapshotB.snapshot_id,
      ]);
      return textResult(request.response_format, "B");
    });
    let current = leaseA;
    const execution = new UtilityPipelineExecutionAdapter({
      clock: { now: () => new Date("2026-07-29T00:00:00.000Z") },
      createRunner: () => ({
        async run(request) {
          const content = (request.services as {
            content: {
              title(
                input: object,
                signal: AbortSignal,
              ): Promise<unknown>;
            };
          }).content;
          await content.title({
            narrations: ["Pinned"],
            source_text: "Pinned",
            strategy: "automatic",
          }, request.signal);
          return { output: { snapshot: "used" } };
        },
        async resume() {
          throw new TypeError("Unexpected resume");
        },
      }),
      providerTasks: {
        providers: {
          restore: async () => {
            throw new TypeError("Unexpected restore");
          },
          retainCurrent: () => current.retain(),
        },
        snapshots: {
          loadForTask: async () => undefined,
          removeForTask: async (taskId) => {
            removed.push(taskId);
          },
          saveForTask: async (taskId, saved) => {
            persisted.push(`${taskId}:${saved.snapshot_id}`);
          },
        },
        standardTaskServices: {
          create(candidate) {
            const selection = {
              model_id: `model-${candidate.snapshot.revision}`,
              provider_id: `provider-${candidate.snapshot.revision}`,
            };
            return {
              definition: { id: "standard-task" },
              lease: candidate,
              services: {
                content: {
                  async title(_request: object, signal: AbortSignal) {
                    return candidate.resolveText(selection).generate({
                      correlation_id:
                        "correlation_01k00000000000000000000000",
                      max_output_tokens: 10,
                      prompt: "STANDARD_TITLE_V1",
                      response_format: "text",
                      selection,
                      task_id: activeTask(candidate.snapshot_id),
                      temperature: 0,
                    }, signal).then((result) => result.response);
                  },
                },
              },
              snapshot: candidate.snapshot,
            } as never;
          },
        },
      },
      registry: { get: () => ({ id: "shared-standard" }) },
      services: {},
      taskRuns: { loadRun: async () => undefined },
    });
    const observer = { onEvent: async () => undefined };

    const taskA = execution.start("task_provider_a", REQUEST, observer);
    await firstProviderCall.started.promise;
    expect(persisted).toEqual([
      `task_provider_a:${snapshotA.snapshot_id}`,
    ]);
    expect(removed).toEqual([]);
    current = leaseB;
    const taskB = execution.start("task_provider_b", REQUEST, observer);
    firstProviderCall.release.resolve();
    await Promise.all([taskA, taskB]);

    expect(calls.get("task_provider_a")).toEqual([snapshotA.snapshot_id]);
    expect(calls.get("task_provider_b")).toEqual([snapshotB.snapshot_id]);
    expect(persisted).toEqual([
      `task_provider_a:${snapshotA.snapshot_id}`,
      `task_provider_b:${snapshotB.snapshot_id}`,
    ]);
    expect(removed.sort()).toEqual(["task_provider_a", "task_provider_b"]);
  });
});

const taskBySnapshot = new Map<string, TaskId>([
  [snapshot(101).snapshot_id, "task_provider_a"],
  [snapshot(102).snapshot_id, "task_provider_b"],
]);

function activeTask(snapshotId: string): TaskId {
  const taskId = taskBySnapshot.get(snapshotId);
  if (taskId === undefined) throw new TypeError("Unknown task snapshot");
  return taskId;
}

function lease(
  config: ProviderConfigSnapshot,
  generate: TextGenerationPort["generate"],
): ProviderRegistryLease {
  const unsupported = () => {
    throw new TypeError("Unexpected capability");
  };
  const registry = {
    catalog: [],
    defaults: {
      text: {
        model_id: `model-${config.revision}`,
        provider_id: `provider-${config.revision}`,
      },
    },
    release() {},
    resolveImage: unsupported,
    resolveSpeech: unsupported,
    resolveText: () => ({ generate }),
    resolveVideo: unsupported,
    resolveVision: unsupported,
    resolveWorkflow: unsupported,
    retain() {
      return lease(config, generate);
    },
    snapshot: config,
    snapshot_id: config.snapshot_id,
  } as ProviderRegistryLease;
  return registry;
}

function textResult(
  responseFormat: "json" | "text",
  response: string,
) {
  return textGenerationResultSchema.parse({
    adapter: { id: "fixture", version: "1.0.0" },
    diagnostics: [],
    response: responseFormat === "text" ? response : { value: response },
    response_format: responseFormat,
  });
}
