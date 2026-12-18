import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ArtifactStore, Clock, EventJournalPort } from "@onepix/application";
import {
  artifactRefSchema,
  type ArtifactRecord,
  type TaskEventPayloadV1,
  type TaskEventRecordV1,
} from "@onepix/domain";
import type {
  ModelDescriptor,
  ProviderConfigSnapshot,
  ProviderFailure,
  SafeProviderProfileV4,
} from "@onepix/model-ports";
import { FsArtifactStore, FsEventStore } from "@onepix/persistence";
import {
  createDirectMediaParameterValidator,
  createDirectMediaProtocolBinding,
  createDirectMediaTaskRecovery,
  createProviderConfigSnapshot,
  transitionDirectMediaTaskRecovery,
  type DirectMediaTaskRecovery,
  type DirectMediaTaskTerminalObservation,
} from "@onepix/provider-adapters";
import { afterEach, describe, expect, it } from "vitest";

import { cloudTaskKey, UtilityDirectMediaTerminalObservationService } from
  "../src/utility/provider/direct-media-observations.js";

const ADAPTER = { id: "dashscope-media", version: "1.0.0" } as const;
const ARTIFACT_ID = "art_01j00000000000000000000000" as const;
const CREDENTIAL_REF = "credential_01j00000000000000000000000" as const;
const PROFILE_ID = "provider_profile_01j00000000000000000000000" as const;
const TASK_ID = "task_direct_media_observation" as const;
const OTHER_TASK_ID = "task_direct_media_observation_other" as const;
const NOW = new Date("2026-08-03T01:02:03.000Z");

const clock: Clock = { now: () => NOW };
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

async function stores(): Promise<{
  readonly artifacts: FsArtifactStore;
  readonly events: FsEventStore;
}> {
  const root = await mkdtemp(join(tmpdir(), "onepix-direct-media-observations-"));
  roots.push(root);
  return {
    artifacts: new FsArtifactStore(root, clock),
    events: new FsEventStore(root),
  };
}

function service(
  artifacts: Pick<ArtifactStore, "get" | "list">,
  events: EventJournalPort,
): UtilityDirectMediaTerminalObservationService {
  return new UtilityDirectMediaTerminalObservationService({
    artifactStore: artifacts,
    clock,
    eventJournal: events,
  });
}

function model(): ModelDescriptor {
  const parameters = createDirectMediaParameterValidator({
    quality: { kind: "enum", values: ["standard", "high"] },
  });
  return {
    adapter: ADAPTER,
    capabilities: ["image"],
    input_modalities: ["text", "image"],
    model_id: "wan2.7-image",
    output_modalities: ["image"],
    parameter_schema: parameters.parameter_schema,
    provider_id: "dashscope",
    verified: true,
    version: "2026-01-01",
  };
}

function profile(selectedModel: ModelDescriptor): SafeProviderProfileV4 {
  return {
    adapter: ADAPTER,
    alias: "DashScope",
    config: {},
    credential_kind: "bearer",
    credential_ref: CREDENTIAL_REF,
    display_name: "DashScope",
    enabled: true,
    endpoint: {
      kind: "https",
      origin: "https://dashscope.aliyuncs.com",
      proxy: null,
    },
    limits: {
      concurrency: 2,
      connect_timeout_ms: 5_000,
      first_byte_timeout_ms: 30_000,
      idle_timeout_ms: 30_000,
      max_attempts: 3,
      retry_base_delay_ms: 250,
      retry_max_delay_ms: 2_000,
      total_timeout_ms: 120_000,
    },
    models: [selectedModel],
    profile_id: PROFILE_ID,
    provider_id: "dashscope",
    result_origins: ["https://dashscope-result.oss-cn-hangzhou.aliyuncs.com"],
    template_id: "dashscope-media",
    template_version: 1,
  };
}

function snapshot(selectedProfile: SafeProviderProfileV4): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({
    defaults: {
      image: {
        model_id: selectedProfile.models[0]!.model_id,
        profile_id: selectedProfile.profile_id,
        provider_id: selectedProfile.provider_id,
      },
    },
    profiles: [selectedProfile],
    revision: 1,
    agent_defaults: {},
    schema_version: 6,
  });
}

function recovery(externalTaskRef = "dashscope/task-observation"): DirectMediaTaskRecovery {
  const selectedModel = model();
  const selectedProfile = profile(selectedModel);
  return createDirectMediaTaskRecovery({
    credential_ref: CREDENTIAL_REF,
    external_task_ref: externalTaskRef,
    model: selectedModel,
    operation: "dashscope-image",
    profile: selectedProfile,
    protocol: createDirectMediaProtocolBinding({
      adapter: ADAPTER,
      capability: "image",
      input_roles: ["reference_image"],
      model_id: selectedModel.model_id,
      model_version: selectedModel.version,
      operation: "dashscope-image",
      output_policy: "dashscope-managed",
      protocol: "dashscope-image-2.7-async",
      provider_id: selectedModel.provider_id,
      submission: "async-task",
      supports_cancel: true,
      version: "1.0.0",
    }),
    snapshot: snapshot(selectedProfile),
    task_id: TASK_ID,
  });
}

function failure(overrides: Partial<ProviderFailure> = {}): ProviderFailure {
  return {
    adapter: ADAPTER,
    code: "OUTPUT_REJECTED",
    correlation_id: "correlation_0123456789abcdefghijklmnop",
    detail: "Provider output was rejected",
    model_id: "wan2.7-image",
    phase: "poll",
    provider_id: "dashscope",
    retryable: false,
    ...overrides,
  };
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

describe("cloud task history", () => {
  it("retains the latest safe status in acceptance order after restart, preserving only explicit recovery artifacts", async () => {
    const {artifacts, events} = await stores();
    const observations = service(artifacts, events);
    const first = recovery("job-2");
    const second = recovery("job-1");
    const polling = transitionDirectMediaTaskRecovery(first, {
      identity: first.identity, expected_state: "submitted", next_state: "polling",
    });
    const artifact = artifactRefSchema.parse({
      digest: "d".repeat(64), id: ARTIFACT_ID, kind: "image", schema_version: 1, task_id: TASK_ID,
    });
    expect(cloudTaskKey(first)).toMatch(/^[a-f0-9]{64}$/u);
    expect(cloudTaskKey(first)).toBe(cloudTaskKey(polling));
    await observations.recordCloudTask(first, "accepted");
    await observations.recordCloudTask(second, "accepted");
    await observations.recordCloudTask(polling, "download_failed");
    await observations.recordCloudTask(second, "downloaded");
    const signal = new AbortController().signal;
    const common = {capability: "image", provider_id: "dashscope", model_id: "wan2.7-image", can_recover: false};
    const firstRow = {...common, cloud_task_id: "job-2", cloud_task_key: cloudTaskKey(first), status: "download_failed"};
    const secondRow = {...common, cloud_task_id: "job-1", cloud_task_key: cloudTaskKey(second), status: "downloaded"};
    expect(await observations.listCloudTasks(TASK_ID, signal)).toEqual([firstRow, secondRow]);
    await observations.recordCloudTask(polling, "downloaded", artifact);
    await observations.recordCloudTask(polling, "downloaded");
    expect(await service(artifacts, events).listCloudTasks(TASK_ID, signal)).toEqual([
      {...firstRow, status: "downloaded", artifact}, secondRow,
    ]);
    const stored = JSON.stringify(await events.read(TASK_ID));
    expect(stored).not.toMatch(/credential|authorization|https?:|snapshot|profile|reservation_token|request_digest/iu);
  });

  it("rejects unsafe identifiers and cross-task artifacts and discards tampered or replayed trace data", async () => {
    const {artifacts, events} = await stores();
    const observations = service(artifacts, events);
    const row = recovery("valid-job");
    await expect(observations.recordCloudTask(recovery(), "accepted")).rejects.toThrow();
    const artifact = artifactRefSchema.parse({
      digest: "d".repeat(64), id: ARTIFACT_ID, kind: "image", schema_version: 1, task_id: OTHER_TASK_ID,
    });
    await expect(observations.recordCloudTask(row, "downloaded", artifact)).rejects.toThrow();
    await observations.recordCloudTask(row, "accepted");
    const [record] = await events.read(TASK_ID);
    if (record?.kind !== "trace") throw new Error("Expected cloud task trace");
    const replayed = service(artifacts, {
      append: async () => { throw new Error("unused"); },
      read: async taskId => [
        {...record, task_id: taskId, event: {...record.event, attributes: {...record.event.attributes, observation_digest: "a".repeat(64)}}},
        {...record, task_id: OTHER_TASK_ID},
      ],
    });
    const controller = new AbortController();
    expect(await replayed.listCloudTasks(TASK_ID, controller.signal)).toEqual([]);
    expect(await replayed.listCloudTasks(OTHER_TASK_ID, controller.signal)).toEqual([]);
    controller.abort();
    await expect(observations.listCloudTasks(TASK_ID, controller.signal)).rejects.toThrow();
  });
});

describe("UtilityDirectMediaTerminalObservationService output verification", () => {
  it("recognizes a persisted and verified MOV output", async () => {
    const { artifacts, events } = await stores();
    const bytes = Buffer.from("0000001466747970717420200000000071742020", "hex");
    await artifacts.put({ bytes, kind: "video", path: `media/${ARTIFACT_ID}.mov`, task_id: TASK_ID });
    const artifact = artifactRefSchema.parse({ digest: sha256(bytes), id: ARTIFACT_ID, kind: "video", schema_version: 1, task_id: TASK_ID });
    expect(await service(artifacts, events).isDurable({ kind: "output", artifact })).toBe(true);
  });
  it("requires the unique task-owned artifact id, manifest fields, and persisted bytes", async () => {
    const { artifacts, events } = await stores();
    const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const digest = sha256(bytes);
    await artifacts.put({
      bytes,
      kind: "image",
      path: `media/${ARTIFACT_ID}.png`,
      task_id: TASK_ID,
    });
    const verifier = service(artifacts, events);
    const artifact = artifactRefSchema.parse({
      digest,
      id: ARTIFACT_ID,
      kind: "image",
      schema_version: 1,
      task_id: TASK_ID,
    });

    await expect(verifier.isDurable({ artifact, kind: "output" })).resolves.toBe(true);
    await expect(verifier.isDurable({
      artifact: artifactRefSchema.parse({
        ...artifact,
        id: "art_01j00000000000000000000001",
      }),
      kind: "output",
    })).resolves.toBe(false);
    await expect(verifier.isDurable({
      artifact: artifactRefSchema.parse({ ...artifact, task_id: OTHER_TASK_ID }),
      kind: "output",
    })).resolves.toBe(false);
    await expect(verifier.isDurable({
      artifact: artifactRefSchema.parse({ ...artifact, digest: "f".repeat(64) }),
      kind: "output",
    })).resolves.toBe(false);
  });

  it("rejects same-name fake bytes, duplicate records, malformed values, and throwing stores", async () => {
    const bytes = Uint8Array.from([1, 2, 3]);
    const digest = sha256(bytes);
    const artifact = artifactRefSchema.parse({
      digest,
      id: ARTIFACT_ID,
      kind: "image",
      schema_version: 1,
      task_id: TASK_ID,
    });
    const record: ArtifactRecord = {
      created_at: NOW.toISOString(),
      kind: "image",
      path: `media/${ARTIFACT_ID}.png`,
      schema_version: 1,
      sha256: digest,
      size: bytes.byteLength,
      task_id: TASK_ID,
    };
    const noEvents: EventJournalPort = {
      append: async () => { throw new Error("unused"); },
      read: async () => [],
    };
    const observation = { artifact, kind: "output" } as const;

    await expect(service({
      get: async () => Uint8Array.from([9, 9, 9]),
      list: async () => [record],
    }, noEvents).isDurable(observation)).resolves.toBe(false);
    await expect(service({
      get: async () => bytes,
      list: async () => [record, record],
    }, noEvents).isDurable(observation)).resolves.toBe(false);
    await expect(service({
      get: async () => bytes,
      list: async () => [{} as ArtifactRecord],
    }, noEvents).isDurable(observation)).resolves.toBe(false);
    await expect(service({
      get: async () => { throw new Error("read failed"); },
      list: async () => [record],
    }, noEvents).isDurable(observation)).resolves.toBe(false);
    await expect(service({
      get: async () => bytes,
      list: async () => { throw new Error("list failed"); },
    }, noEvents).isDurable(observation)).resolves.toBe(false);
  });
});

describe("UtilityDirectMediaTerminalObservationService safe failures", () => {
  it.each(["invalid_request", "permission", "quota", "content_policy", "upstream", "unknown"])("persists a finite DashScope terminal failure class without raw details: %s", async category => {
    const { artifacts, events } = await stores();
    const observations = service(artifacts, events);
    const observation = await observations.observeFailure({ failure: { ...failure(), code: "UPSTREAM_REJECTED", detail: `DASHSCOPE_VIDEO_TERMINAL_FAILURE:${category}` }, recovery: recovery() });
    expect((await events.read(TASK_ID))[0]).toMatchObject({ event: { attributes: { failure_class: category, code: "UPSTREAM_REJECTED", phase: "poll", retryable: false } } });
    expect(JSON.stringify(await events.read(TASK_ID))).not.toContain("DASHSCOPE_VIDEO_TERMINAL_FAILURE");
    await expect(observations.isDurable(observation)).resolves.toBe(true);
  });

  it("does not persist an unknown raw terminal code or message as a failure class", async () => {
    const { artifacts, events } = await stores();
    const observations = service(artifacts, events);
    await observations.observeFailure({ failure: { ...failure(), code: "UPSTREAM_REJECTED", detail: "DASHSCOPE_VIDEO_TERMINAL_FAILURE:private-code" }, recovery: recovery() });
    const records = await events.read(TASK_ID);
    expect(records[0]).not.toMatchObject({ event: { attributes: { failure_class: expect.anything() } } });
    expect(JSON.stringify(records)).not.toContain("private-code");
  });

  it("persists a bounded task-owned digest-pinned event before returning its observation", async () => {
    const { artifacts, events } = await stores();
    const observations = service(artifacts, events);

    const observation = await observations.observeFailure({
      failure: failure(),
      recovery: recovery(),
    });

    expect(observation).toEqual({
      digest: expect.stringMatching(/^[a-f0-9]{64}$/u),
      kind: "safe-failure",
      task_id: TASK_ID,
    });
    await expect(observations.isDurable(observation)).resolves.toBe(true);
    const persisted = await events.read(TASK_ID);
    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toMatchObject({
      event: {
        attributes: {
          adapter_id: "dashscope-media",
          adapter_version: "1.0.0",
          binding_digest: recovery().binding_digest,
          code: "OUTPUT_REJECTED",
          event_type: "direct-media.safe-failure",
          model_id: "wan2.7-image",
          observation_digest: observation.digest,
          phase: "poll",
          provider_id: "dashscope",
          retryable: false,
          schema_version: 1,
        },
        name: "direct-media.safe-failure",
        sequence: 0,
        timestamp: NOW.toISOString(),
      },
      kind: "trace",
      task_id: TASK_ID,
    });
    const encoded = JSON.stringify(persisted[0]);
    expect(encoded).not.toContain("Provider output was rejected");
    expect(encoded).not.toMatch(/credential|authorization|https?:|body/iu);
  });

  it("rejects cross-task and digest-tampered observations after a fresh journal read", async () => {
    const { artifacts, events } = await stores();
    const observations = service(artifacts, events);
    const observation = await observations.observeFailure({
      failure: failure(),
      recovery: recovery(),
    });

    const crossTask = {
      ...observation,
      task_id: OTHER_TASK_ID,
    } as DirectMediaTaskTerminalObservation;
    const wrongDigest = {
      ...observation,
      digest: "f".repeat(64),
    } as DirectMediaTaskTerminalObservation;
    await expect(observations.isDurable(crossTask)).resolves.toBe(false);
    await expect(observations.isDurable(wrongDigest)).resolves.toBe(false);
  });

  it("fails closed for mismatched failures and malformed or throwing journals", async () => {
    const { artifacts } = await stores();
    let appendCalls = 0;
    const malformed: EventJournalPort = {
      append: async () => {
        appendCalls += 1;
        return {} as TaskEventRecordV1;
      },
      read: async () => [{} as TaskEventRecordV1],
    };
    const throwing: EventJournalPort = {
      append: async () => { throw new Error("append failed"); },
      read: async () => { throw new Error("read failed"); },
    };

    await expect(service(artifacts, malformed).observeFailure({
      failure: failure({ provider_id: "other" }),
      recovery: recovery(),
    })).rejects.toThrow("Direct media terminal observation failed");
    expect(appendCalls).toBe(0);
    await expect(service(artifacts, malformed).observeFailure({
      failure: failure(),
      recovery: recovery(),
    })).rejects.toThrow("Direct media terminal observation failed");
    await expect(service(artifacts, malformed).isDurable({
      digest: "a".repeat(64),
      kind: "safe-failure",
      task_id: TASK_ID,
    })).resolves.toBe(false);
    await expect(service(artifacts, throwing).observeFailure({
      failure: failure(),
      recovery: recovery(),
    })).rejects.toThrow("Direct media terminal observation failed");
    await expect(service(artifacts, throwing).isDurable({
      digest: "a".repeat(64),
      kind: "safe-failure",
      task_id: TASK_ID,
    })).resolves.toBe(false);
  });

  it("rejects a forged matching digest when the persisted event body does not hash to it", async () => {
    const digest = "a".repeat(64);
    const payload: TaskEventPayloadV1 = {
      event: {
        attributes: {
          adapter_id: "dashscope-media",
          adapter_version: "1.0.0",
          binding_digest: "b".repeat(64),
          code: "OUTPUT_REJECTED",
          event_type: "direct-media.safe-failure",
          model_id: "wan2.7-image",
          observation_digest: digest,
          phase: "poll",
          provider_id: "dashscope",
          retryable: false,
          schema_version: 1,
        },
        name: "direct-media.safe-failure",
        schema_version: 1,
        sequence: 0,
        timestamp: NOW.toISOString(),
      },
      kind: "trace",
    };
    const forged: TaskEventRecordV1 = {
      ...payload,
      journal_sequence: 0,
      schema_version: 1,
      task_id: TASK_ID,
    };
    const events: EventJournalPort = {
      append: async () => forged,
      read: async () => [forged],
    };
    const artifacts: Pick<ArtifactStore, "get" | "list"> = {
      get: async () => undefined,
      list: async () => [],
    };

    await expect(service(artifacts, events).isDurable({
      digest,
      kind: "safe-failure",
      task_id: TASK_ID,
    })).resolves.toBe(false);
  });
});
