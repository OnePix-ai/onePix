import {
  agentStatusEventSchema,
  batchActivitySchema,
  desktopBatchCreateInputSchema,
  historyMediaDescriptorSchema,
  historyUtilityFrameSummarySchema,
  historyUtilityDetailSchema,
  historyExportGrantSchema,
  historyVideoSaveGrantSchema,
  preparedProviderRegistryIdSchema,
  utilityCommandSchema,
  utilityEventSchema,
  type ProviderActivationResult,
  type ProviderConnectionCapabilitySummary,
  type ProviderConnectionTestResult,
  type PreparedProviderRegistry,
} from "@onepix/contracts";
import { createProviderConfigSnapshot } from "@onepix/provider-adapters";
import { describe, expect, expectTypeOf, it } from "vitest";

const SNAPSHOT = createProviderConfigSnapshot({
  defaults: {},
  profiles: [],
  revision: 1,
  agent_defaults: {},
  schema_version: 6,
});
const ENVELOPE = {
  request_id: "provider_request_01j00000000000000000000000",
  schema_version: 1 as const,
  timestamp: "2026-07-29T00:00:00.000Z",
};
const PREPARED_ID = "provider_prepared_01j00000000000000000000000";
const REMOVAL_ID = "provider_removal_01j00000000000000000000000";
const PROFILE_ID = "provider_profile_01j00000000000000000000000";
const CREDENTIAL_REF = "credential_01j00000000000000000000000";
const MODEL = {
  adapter: { id: "openai-compatible", version: "1.0.0" },
  capabilities: ["text"],
  input_modalities: ["text"],
  model_id: "gpt-4.1-mini",
  output_modalities: ["text", "json"],
  parameter_schema: {},
  provider_id: "openai",
  verified: true,
  version: "provider-managed",
} as const;
const WORKFLOW_AVAILABILITY = {
  mapping_required: 2,
  ready: 18,
  total: 21,
  unsupported_output: 1,
} as const;

describe("provider Utility contracts", () => {
  it("accepts only bounded original workflow refresh startup metadata", () => {
    const event = { ...ENVELOPE, type: "provider.workflow-refresh-started", profile_id: PROFILE_ID, snapshot_id: SNAPSHOT.snapshot_id, workload: { source_count: 21, concurrency: 4 } };
    expect(utilityEventSchema.parse(event)).toEqual(event);
    for (const workload of [{source_count:0,concurrency:4},{source_count:257,concurrency:4},{source_count:21,concurrency:0},{source_count:21,concurrency:5},{source_count:21,concurrency:4,timeout_ms:600000}]) {
      expect(utilityEventSchema.safeParse({...event,workload}).success).toBe(false);
    }
  });

  it("accepts only the exact bounded prepared Registry ID", () => {
    expect(preparedProviderRegistryIdSchema.parse(PREPARED_ID)).toBe(PREPARED_ID);
    for (const value of [
      "provider_prepared_01J00000000000000000000000",
      "provider_prepared_short",
      `${PREPARED_ID}0`,
      "prepared_01j00000000000000000000000",
    ]) {
      expect(preparedProviderRegistryIdSchema.safeParse(value).success).toBe(false);
    }
  });

  it.each([
    { ...ENVELOPE, snapshot: SNAPSHOT, type: "provider.prepare" },
    { ...ENVELOPE, prepared_id: PREPARED_ID, type: "provider.activate" },
    {
      ...ENVELOPE,
      prepared_id: PREPARED_ID,
      reservation_id: REMOVAL_ID,
      type: "provider.removal-activate",
    },
    { ...ENVELOPE, prepared_id: PREPARED_ID, type: "provider.discard" },
    {
      ...ENVELOPE,
      credential_ref: CREDENTIAL_REF,
      type: "provider.credential-references",
    },
    {
      ...ENVELOPE,
      profile_id: PROFILE_ID,
      type: "provider.profile-references",
    },
    {
      ...ENVELOPE,
      profile_id: PROFILE_ID,
      type: "provider.profile-removal-reserve",
    },
    {
      ...ENVELOPE,
      credential_ref: CREDENTIAL_REF,
      type: "provider.credential-removal-reserve",
    },
    {
      ...ENVELOPE,
      reservation_id: REMOVAL_ID,
      type: "provider.removal-protect",
    },
    {
      ...ENVELOPE,
      reservation_id: REMOVAL_ID,
      type: "provider.removal-release",
    },
    {
      ...ENVELOPE,
      reservation_id: REMOVAL_ID,
      type: "provider.removal-renew",
    },
    {
      ...ENVELOPE,
      profile_id: PROFILE_ID,
      type: "provider.test",
    },
    {
      ...ENVELOPE,
      profile_id: PROFILE_ID,
      type: "provider.model-refresh",
    },
    {
      ...ENVELOPE,
      type: "provider.connection-capabilities",
    },
    {
      ...ENVELOPE,
      type: "provider.action-transfer-catalog",
    },
    {
      ...ENVELOPE,
      type: "provider.i2v-catalog",
    },
    {
      ...ENVELOPE,
      profile_id: PROFILE_ID,
      snapshot: SNAPSHOT,
      type: "provider.workflow-refresh",
    },
  ])("accepts the safe command $type", (command) => {
    expect(utilityCommandSchema.parse(command)).toEqual(command);
  });

  it.each([
    {
      ...ENVELOPE,
      prepared_id: PREPARED_ID,
      snapshot_id: SNAPSHOT.snapshot_id,
      type: "provider.prepared",
    },
    { ...ENVELOPE, snapshot_id: SNAPSHOT.snapshot_id, type: "provider.activated" },
    { ...ENVELOPE, prepared_id: PREPARED_ID, type: "provider.discarded" },
    {
      ...ENVELOPE,
      referenced: true,
      type: "provider.credential-referenced",
    },
    {
      ...ENVELOPE,
      referenced: false,
      type: "provider.profile-referenced",
    },
    {
      ...ENVELOPE,
      reservation_id: REMOVAL_ID,
      type: "provider.removal-reserved",
    },
    {
      ...ENVELOPE,
      reservation_id: REMOVAL_ID,
      type: "provider.removal-protected",
    },
    {
      ...ENVELOPE,
      reservation_id: REMOVAL_ID,
      type: "provider.removal-released",
    },
    {
      ...ENVELOPE,
      reservation_id: REMOVAL_ID,
      type: "provider.removal-renewed",
    },
    {
      ...ENVELOPE,
      mode: "local-validation",
      model_id: "fixture-text-model",
      provider_id: "fixture-provider",
      type: "provider.tested",
    },
    {
      ...ENVELOPE,
      capabilities: [{ mode: "remote-safe", profile_id: PROFILE_ID }],
      type: "provider.connection-capabilities-listed",
    },
    {
      ...ENVELOPE,
      models: [MODEL],
      profile_id: PROFILE_ID,
      stale: false,
      type: "provider.models-refreshed",
    },
    {
      ...ENVELOPE,
      capabilities: [{
        display_name: "wan2.7-videoedit (DashScope)",
        selection: {
          model_id: "wan2.7-videoedit",
          profile_id: PROFILE_ID,
          provider_id: "dashscope",
        },
        source: "direct",
      }],
      type: "provider.action-transfer-cataloged",
    },
    {
      ...ENVELOPE,
      capabilities: [{
        display_name: "wan2.7-i2v (DashScope)",
        selection: {
          model_id: "wan2.7-i2v",
          profile_id: PROFILE_ID,
          provider_id: "dashscope",
        },
        source: "direct",
      }],
      type: "provider.i2v-cataloged",
    },
    {
      ...ENVELOPE,
      prepared_id: PREPARED_ID,
      profile_id: PROFILE_ID,
      snapshot_id: SNAPSHOT.snapshot_id,
      type: "provider.workflow-refreshed",
      workflow_availability: WORKFLOW_AVAILABILITY,
    },
    {
      ...ENVELOPE,
      error: { code: "CONFIG_INVALID", message: "Provider operation failed" },
      type: "provider.failed",
    },
  ])("accepts the safe event $type", (event) => {
    expect(utilityEventSchema.parse(event)).toEqual(event);
  });

  it("rejects credential, prompt, body, endpoint, and unknown fields", () => {
    const values = [
      { ...ENVELOPE, credential: "forbidden", snapshot: SNAPSHOT, type: "provider.prepare" },
      { ...ENVELOPE, prepared_id: PREPARED_ID, prompt: "forbidden", type: "provider.activate" },
      { ...ENVELOPE, prepared_id: PREPARED_ID, response_body: {}, type: "provider.discarded" },
      {
        ...ENVELOPE,
        credential_ref: CREDENTIAL_REF,
        task_ids: ["task_secret_inventory"],
        type: "provider.credential-references",
      },
      {
        ...ENVELOPE,
        path: "/private/tasks/provider-snapshot.json",
        referenced: true,
        type: "provider.profile-referenced",
      },
      {
        ...ENVELOPE,
        reservation_id: REMOVAL_ID,
        task_ids: ["task_secret_inventory"],
        type: "provider.removal-renew",
      },
      {
        ...ENVELOPE,
        endpoint: "https://provider.example/v1/models",
        model_id: "fixture-text-model",
        provider_id: "fixture-provider",
        type: "provider.tested",
      },
      {
        ...ENVELOPE,
        endpoint: "https://provider.example/v1/models",
        profile_id: PROFILE_ID,
        type: "provider.model-refresh",
      },
      {
        ...ENVELOPE,
        models: [MODEL],
        profile_id: PROFILE_ID,
        raw_body: "forbidden",
        stale: false,
        type: "provider.models-refreshed",
      },
      {
        ...ENVELOPE,
        credential: "forbidden",
        profile_id: PROFILE_ID,
        snapshot: SNAPSHOT,
        type: "provider.workflow-refresh",
      },
      {
        ...ENVELOPE,
        prepared_id: PREPARED_ID,
        profile_id: PROFILE_ID,
        remote_workflow_ref: "forbidden",
        snapshot_id: SNAPSHOT.snapshot_id,
        type: "provider.workflow-refreshed",
        workflow_availability: WORKFLOW_AVAILABILITY,
      },
      {
        ...ENVELOPE,
        prepared_id: PREPARED_ID,
        profile_id: PROFILE_ID,
        snapshot_id: SNAPSHOT.snapshot_id,
        type: "provider.workflow-refreshed",
        workflow_availability: {
          ...WORKFLOW_AVAILABILITY,
          total: WORKFLOW_AVAILABILITY.total + 1,
        },
      },
    ];
    expect(utilityCommandSchema.safeParse(values[0]).success).toBe(false);
    expect(utilityCommandSchema.safeParse(values[1]).success).toBe(false);
    expect(utilityEventSchema.safeParse(values[2]).success).toBe(false);
    expect(utilityCommandSchema.safeParse(values[3]).success).toBe(false);
    expect(utilityEventSchema.safeParse(values[4]).success).toBe(false);
    expect(utilityCommandSchema.safeParse(values[5]).success).toBe(false);
    expect(utilityEventSchema.safeParse(values[6]).success).toBe(false);
    expect(utilityCommandSchema.safeParse(values[7]).success).toBe(false);
    expect(utilityEventSchema.safeParse(values[8]).success).toBe(false);
    expect(utilityCommandSchema.safeParse(values[9]).success).toBe(false);
    expect(utilityEventSchema.safeParse(values[10]).success).toBe(false);
    expect(utilityEventSchema.safeParse(values[11]).success).toBe(false);
  });

  it("exports the promised result shapes", () => {
    expectTypeOf<PreparedProviderRegistry>().toEqualTypeOf<{
      readonly prepared_id: string;
      readonly snapshot_id: typeof SNAPSHOT.snapshot_id;
    }>();
    expectTypeOf<ProviderActivationResult>().toEqualTypeOf<{
      readonly snapshot_id: typeof SNAPSHOT.snapshot_id;
    }>();
    expectTypeOf<ProviderConnectionTestResult>().toEqualTypeOf<{
      readonly mode: "local-validation" | "remote-safe";
      readonly model_id?: string | undefined;
      readonly provider_id: string;
    }>();
    expectTypeOf<ProviderConnectionCapabilitySummary>().toEqualTypeOf<{
      readonly mode: "local-validation" | "remote-safe";
      readonly profile_id: string;
    }>();
  });

  it("rejects unsafe connection capability metadata", () => {
    for (const capability of [
      { mode: "generation", profile_id: PROFILE_ID },
      { endpoint: "https://provider.example", mode: "remote-safe", profile_id: PROFILE_ID },
      { credential_ref: "credential_01j00000000000000000000000", mode: "local-validation", profile_id: PROFILE_ID },
    ]) {
      expect(utilityEventSchema.safeParse({
        ...ENVELOPE,
        capabilities: [capability],
        type: "provider.connection-capabilities-listed",
      }).success).toBe(false);
    }
  });
});

describe("Agent Utility contracts", () => {
  const session = {
    agent_session_id: `agt_${"a".repeat(32)}`,
    created_at: ENVELOPE.timestamp,
    owner_token: `agt_owner_${"b".repeat(64)}`,
    revision: 0,
    schema_version: 1 as const,
    status: "planning" as const,
    updated_at: ENVELOPE.timestamp,
  };

  it("accepts closed Agent commands and redacted events", () => {
    const request = {
      agent_session_id: session.agent_session_id,
      owner_token: session.owner_token,
    };
    expect(utilityCommandSchema.parse({
      ...ENVELOPE,
      ...request,
      type: "agent.cancel",
    })).toMatchObject({ type: "agent.cancel" });
    expect(utilityCommandSchema.parse({
      ...ENVELOPE,
      type: "agent.current",
    })).toMatchObject({ type: "agent.current" });
    expect(utilityEventSchema.parse({
      ...ENVELOPE,
      event: agentStatusEventSchema.parse({
        schema_version: 1,
        sequence: 0,
        session,
        timestamp: ENVELOPE.timestamp,
      }),
      type: "agent.status",
    })).toMatchObject({ type: "agent.status" });
  });

  it("rejects raw Agent output, paths, credentials, and mismatched ownership", () => {
    for (const unsafe of [
      { path: "/tmp/input.md" },
      { credential: "secret" },
      { raw_model_output: "provider response" },
    ]) {
      expect(utilityEventSchema.safeParse({
        ...ENVELOPE,
        event: {
          schema_version: 1,
          sequence: 0,
          session,
          timestamp: ENVELOPE.timestamp,
        },
        type: "agent.status",
        ...unsafe,
      }).success).toBe(false);
    }
  });
});

describe("Batch Utility contracts", () => {
  const input = desktopBatchCreateInputSchema.parse({
    configuration: {
      n_scenes: 3,
      speech: {
        mode: "direct",
        selection: {
          model_id: "speech-a",
          profile_id: "provider_profile_01j00000000000000000000001",
          provider_id: "provider-a",
        },
      },
      text_selection: {
        model_id: "text-a",
        profile_id: "provider_profile_01j00000000000000000000002",
        provider_id: "provider-a",
      },
      visual: {
        max_prompt_words: 60,
        min_prompt_words: 30,
        model_id: "visual-a",
        profile_id: "provider_profile_01j00000000000000000000003",
        provider_id: "provider-a",
      },
    },
    schema_version: 2,
    topics: ["first", "second"],
  });
  const activity = batchActivitySchema.parse({
    active_index: null,
    batch_id: "task_batch",
    completed: 2,
    items: [
      { index: 0, status: "succeeded", task_id: "task_first" },
      {
        error: {
          code: "WORKFLOW_FAILED",
          message: "Batch item failed",
          retryable: false,
        },
        index: 1,
        status: "failed",
        task_id: "task_second",
      },
    ],
    phase: "completed",
    schema_version: 1,
    total: 2,
  });

  it("accepts exact Batch commands and path-free events", () => {
    const command = {
      ...ENVELOPE,
      batch_id: "task_batch",
      child_task_ids: ["task_first", "task_second"],
      input,
      type: "batch.start",
    };
    expect(utilityCommandSchema.parse(command)).toEqual(command);
    expect(utilityCommandSchema.parse({
      ...ENVELOPE,
      batch_id: "task_batch",
      type: "batch.cancel",
    })).toEqual({ ...ENVELOPE, batch_id: "task_batch", type: "batch.cancel" });
    expect(utilityEventSchema.parse({
      ...ENVELOPE,
      activity,
      batch_id: "task_batch",
      type: "batch.event",
    })).toEqual({ ...ENVELOPE, activity, batch_id: "task_batch", type: "batch.event" });
  });

  it("rejects mismatched, duplicate, extra, and output-bearing Batch messages", () => {
    const base = {
      ...ENVELOPE,
      batch_id: "task_batch",
      child_task_ids: ["task_first", "task_second"],
      input,
      type: "batch.start",
    };
    for (const command of [
      { ...base, creation_authorization: {schema_version:1,execution_policy:{mode:"direct"},capabilities:["standard"],budget:{max_calls:17,cost_policy:{kind:"unknown_allowed"}}} },
      { ...base, child_task_ids: ["task_first"] },
      { ...base, child_task_ids: ["task_first", "task_first"] },
      { ...base, child_task_ids: ["task_batch", "task_second"] },
      { ...base, output: { private_path: "/private/final.mp4" } },
    ]) {
      expect(utilityCommandSchema.safeParse(command).success).toBe(false);
    }
    expect(utilityEventSchema.safeParse({
      ...ENVELOPE,
      activity,
      batch_id: "task_other",
      type: "batch.event",
    }).success).toBe(false);
  });
});

const HISTORY_REQUEST_ID = "provider_request_history0001";
const HISTORY_TASK_ID = "task_history_contract";
const HISTORY_DIGEST = "b".repeat(64);
const HISTORY_GRANT_ID = `history_grant_${"a".repeat(32)}`;
const HISTORY_ENVELOPE = {
  request_id: HISTORY_REQUEST_ID,
  schema_version: 1 as const,
  timestamp: "2026-08-04T08:00:00.000Z",
};
const EMPTY_HISTORY_PAGE = {
  items: [],
  page: 1,
  page_size: 20,
  schema_version: 1 as const,
  stats: {
    cancelled: 0,
    completed: 0,
    failed: 0,
    interrupted: 0,
    pending: 0,
    running: 0,
    schema_version: 1 as const,
    total: 0,
  },
  total: 0,
  total_pages: 0,
};
const HISTORY_SUMMARY = {
  completed_at: "2026-08-04T08:01:00.000Z",
  created_at: "2026-08-04T08:00:00.000Z",
  diagnostic_code: null,
  duration_seconds: 10,
  export_available: true,
  frame_count: 0,
  has_final_video: true,
  persistence_warning: false,
  pipeline_id: "standard",
  resumable: false,
  schema_version: 1 as const,
  status: "completed" as const,
  task_id: HISTORY_TASK_ID,
  title: "History contract",
  updated_at: "2026-08-04T08:01:00.000Z",
};
const HISTORY_MEDIA = {
  digest: HISTORY_DIGEST,
  media_type: "video/mp4" as const,
  path: "final/video.mp4",
  purpose: "final_playback" as const,
  schema_version: 1 as const,
  size: 512,
  task_id: HISTORY_TASK_ID,
};
const HISTORY_DETAIL = {
  delete_eligible: true,
  export_eligible: true,
  facts: [],
  final_media: HISTORY_MEDIA,
  frames: [],
  schema_version: 1 as const,
  summary: HISTORY_SUMMARY,
  terminal_diagnostic: null,
  warnings: [],
};

describe("history Utility contracts", () => {
  it("accepts exact bounded list, get, export, save, and delete commands", () => {
    const importGrant = {
      expires_at: "2026-08-04T08:05:00.000Z",
      grant_id: HISTORY_GRANT_ID,
      schema_version: 1 as const,
      source_path: "/Users/example/legacy",
    };
    const exportGrant = {
      destination_path: "C:\\Users\\example\\history.zip",
      expires_at: "2026-08-04T08:05:00.000Z",
      grant_id: HISTORY_GRANT_ID,
      replace: false,
      schema_version: 1 as const,
      task_id: HISTORY_TASK_ID,
    };
    const videoSaveGrant = {
      destination_path: "C:\\Users\\example\\history.mp4",
      expires_at: "2026-08-04T08:05:00.000Z",
      grant_id: HISTORY_GRANT_ID,
      replace: false,
      schema_version: 1 as const,
      task_id: HISTORY_TASK_ID,
    };

    expect(historyExportGrantSchema.parse(exportGrant)).toEqual(exportGrant);
    expect(historyVideoSaveGrantSchema.parse(videoSaveGrant)).toEqual(videoSaveGrant);

    const commands = [
      {
        ...HISTORY_ENVELOPE,
        query: { schema_version: 1 },
        type: "history.list",
      },
      {
        ...HISTORY_ENVELOPE,
        task_id: HISTORY_TASK_ID,
        type: "history.get",
      },
      { ...HISTORY_ENVELOPE, grant: exportGrant, type: "history.export" },
      {
        ...HISTORY_ENVELOPE,
        grant: videoSaveGrant,
        type: "history.save-video",
      },
      {
        ...HISTORY_ENVELOPE,
        task_id: HISTORY_TASK_ID,
        type: "history.delete",
      },
    ];

    for (const command of commands) {
      expect(utilityCommandSchema.parse(command)).toMatchObject({
        request_id: HISTORY_REQUEST_ID,
        type: command.type,
      });
    }
    expect(utilityCommandSchema.safeParse({
      ...HISTORY_ENVELOPE,
      grant: importGrant,
      type: "history.import",
    }).success).toBe(false);
  });

  it("rejects unsafe paths, stale grants, unknown fields, and oversized IDs", () => {
    expect(utilityCommandSchema.safeParse({
      ...HISTORY_ENVELOPE,
      grant: {
        expires_at: "2026-08-04T08:05:00.000Z",
        grant_id: HISTORY_GRANT_ID,
        schema_version: 1,
        source_path: "/Users/example/legacy",
      },
      type: "history.import",
    }).success).toBe(false);
    expect(utilityCommandSchema.safeParse({
      ...HISTORY_ENVELOPE,
      request_id: "h".repeat(65),
      task_id: HISTORY_TASK_ID,
      type: "history.get",
    }).success).toBe(false);
    expect(utilityCommandSchema.safeParse({
      ...HISTORY_ENVELOPE,
      raw_path: "/private/task",
      task_id: HISTORY_TASK_ID,
      type: "history.get",
    }).success).toBe(false);
  });

  it("carries verified media descriptors without public URLs", () => {
    expect(historyMediaDescriptorSchema.parse(HISTORY_MEDIA)).toEqual(HISTORY_MEDIA);
    expect(historyUtilityDetailSchema.parse(HISTORY_DETAIL)).toEqual(HISTORY_DETAIL);
    expect(historyMediaDescriptorSchema.parse({
      ...HISTORY_MEDIA,
      path: "frames/001/clip.mp4",
      purpose: "frame_preview",
    }).purpose).toBe("frame_preview");
    expect(historyMediaDescriptorSchema.safeParse({
      ...HISTORY_MEDIA,
      media_type: "image/png",
      path: "final/image.png",
    }).success).toBe(false);
    expect(historyMediaDescriptorSchema.safeParse({
      ...HISTORY_MEDIA,
      url: `onepix-media://history/${HISTORY_DIGEST}.mp4`,
    }).success).toBe(false);
    expect(historyUtilityDetailSchema.safeParse({
      ...HISTORY_DETAIL,
      final_media: { ...HISTORY_MEDIA, task_id: "task_other" },
    }).success).toBe(false);
    expect(historyUtilityFrameSummarySchema.safeParse({
      duration_seconds: 1,
      index: 0,
      media: {
        ...HISTORY_MEDIA,
        path: "frames/001/clip.mp4",
        purpose: "frame_preview",
      },
      media_kind: "image",
      narration: "Video preview",
      schema_version: 1,
    }).success).toBe(false);
  });

  it("accepts one exact terminal event per history operation", () => {
    const events = [
      { ...HISTORY_ENVELOPE, page: EMPTY_HISTORY_PAGE, type: "history.listed" },
      { ...HISTORY_ENVELOPE, detail: HISTORY_DETAIL, type: "history.got" },
      {
        ...HISTORY_ENVELOPE,
        result: {
          display_name: "task_history_contract.zip",
          schema_version: 1,
          status: "exported",
        },
        type: "history.exported",
      },
      {
        ...HISTORY_ENVELOPE,
        result: {
          display_name: "task_history_contract.mp4",
          schema_version: 1,
          status: "saved",
        },
        type: "history.video-saved",
      },
      {
        ...HISTORY_ENVELOPE,
        result: {
          schema_version: 1,
          status: "deleted",
          task_id: HISTORY_TASK_ID,
        },
        type: "history.deleted",
      },
    ];

    for (const event of events) {
      expect(utilityEventSchema.parse(event)).toEqual(event);
    }
  });

  it("keeps history failures sanitized and paired to their request", () => {
    const failure = {
      ...HISTORY_ENVELOPE,
      error: {
        code: "STORAGE_FAILED" as const,
        message: "History operation failed",
        retryable: false,
      },
      operation: "get" as const,
      type: "history.failed" as const,
    };
    expect(utilityEventSchema.parse(failure)).toEqual(failure);
    expect(utilityEventSchema.parse({
      ...failure,
      operation: "save-video",
    })).toMatchObject({ operation: "save-video" });
    expect(utilityEventSchema.safeParse({
      ...failure,
      error: { ...failure.error, message: "Failed at /private/task" },
    }).success).toBe(false);
    expect(utilityEventSchema.safeParse({
      ...failure,
      raw_error: { stack: "secret" },
    }).success).toBe(false);
    expect(utilityEventSchema.safeParse({
      ...failure,
      request_id: "different request with spaces",
    }).success).toBe(false);
  });
});

describe("task session Utility contracts", () => {
  it("carries a strict turn-scoped assistant failure in durable detail", () => {
    const taskSessionId = `task_session_${"a".repeat(26)}`;
    const failure = {
      event_id: `task_session_event_${"b".repeat(26)}`,
      payload: {
        code: "PROVIDER_TRANSIENT",
        reason: "provider_timeout",
        retryable: true,
        stage: "conversation",
        type: "assistant.failure",
      },
      schema_version: 1,
      sequence: 1,
      task_session_id: taskSessionId,
      timestamp: ENVELOPE.timestamp,
    };
    const detail = {
      agent_attempt_ids: [],
      conversation: [failure],
      created_at: ENVELOPE.timestamp,
      display_title: "兔子短片",
      kind: "agent",
      output_policy: "global",
      phase: "conversing",
      revision: 1,
      runs: [],
      schema_version: 1,
      task_session_id: taskSessionId,
      updated_at: ENVELOPE.timestamp,
    };
    expect(utilityEventSchema.safeParse({
      ...ENVELOPE,
      detail,
      type: "task-session.detail",
    }).success).toBe(true);
    expect(utilityEventSchema.safeParse({
      ...ENVELOPE,
      detail: {
        ...detail,
        conversation: [{
          ...failure,
          payload: { ...failure.payload, message: "provider leaked detail" },
        }],
      },
      type: "task-session.detail",
    }).success).toBe(false);
  });
});
