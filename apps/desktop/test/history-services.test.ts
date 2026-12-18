import { createHash } from "node:crypto";
import { canonicalProviderJson } from "@onepix/provider-adapters";
import { cloudFixture } from "./cloud-task-fixture.js";
import {
  createActionTransferInput,
  createAssetBasedInput,
  createDigitalHumanInput,
  createImageToVideoInput,
  createStandardInput,
} from "@onepix/application";
import {
  storyboardSchema,
  templateBundleRefSchema,
  taskEventRecordSchema,
  taskMetadataSchema,
  taskRunSchema,
  type ArtifactRecord,
  type TaskEventRecordV1,
  type TaskId,
  type TaskMetadata,
  type TaskRunV1,
  type TaskWorkspaceRecordV1,
} from "@onepix/domain";
import type {
  HistoryReconcileResult,
  HistoryStoredBundle,
  StoredProjectV1,
} from "@onepix/persistence";
import { describe, expect, it, vi } from "vitest";

import {
  createDesktopHistoryService,
  type DesktopHistoryRepository,
} from "../src/utility/history/services.js";
import { projectHistoryBundle,projectUnavailableHistorySummary,resolveHistoryFinalVideoArtifact } from "../src/utility/history/project-history.js";
import {failedSeriesHistoryFixture} from "./history-series-recovery-fixture.js";

import { temporaryVideoUploadFailures } from "@onepix/model-ports/temporary-video-upload-failures";
import { mapProviderFailure } from "../src/utility/standard/content-service.js";

const SIGNAL = new AbortController().signal;

it("exposes manual checkpoint recovery for the original failed creation series without changing retryability",async()=>{
 const stored=await failedSeriesHistoryFixture(),before=structuredClone(stored),projected=projectHistoryBundle(stored);
 expect(projected.summary).toMatchObject({task_id:stored.run.task_id,status:"failed",resumable:true});
 expect(projected.terminal_diagnostic).toMatchObject({code:"WORKFLOW_FAILED",retryable:false});
 expect(stored).toEqual(before);
});

it("retains the bounded provider diagnostic and specific message in task history", async () => {
  const stored = await failedSeriesHistoryFixture();
  const failure = {
    code: "PROVIDER_TRANSIENT" as const, message: "Vision provider request timed out", retryable: false,
    diagnostic: { stage: "prepare_assets", provider: {
      code: "TIMEOUT", correlation_id: `correlation_${"c".repeat(26)}`, phase: "connect", provider_id: "openai-image",
    } },
  };
  const projected = projectHistoryBundle({ ...stored, run: { ...stored.run, error: failure } });
  expect(projected.terminal_diagnostic).toEqual(failure);
});

it.each(Object.values(temporaryVideoUploadFailures))("retains the safe beacon.host $code failure across provider mapping and persisted history", async failure => {
  const stored = await failedSeriesHistoryFixture();
  const provider = { ...failure, adapter:{id:"dashscope-media",version:"1.0.0"}, provider_id:"dashscope", retryable:false,
    correlation_id:`correlation_${"b".repeat(26)}` };
  for (const capability of ["Video","Vision"] as const) {
    const error = mapProviderFailure(provider, capability);
    const detail = projectHistoryBundle({...stored,run:{...stored.run,error}});
    expect(detail.terminal_diagnostic).toMatchObject({message:failure.detail,retryable:false});
    const unsafe = mapProviderFailure({...provider,detail:failure.detail + " https://beacon.host/private/video.mov"},capability);
    expect(unsafe.message).not.toMatch(/beacon\.host|private/);
    const wrongPhase = mapProviderFailure({...provider,phase:"submit"},capability);
    expect(wrongPhase.message).not.toContain("beacon.host");
  }
});

it.each([
 "missing metadata","wrong metadata task","wrong metadata creation time","invalid series input",
 "missing origin","standalone origin","different pipeline","missing progress","started only",
 "trace completion only","foreign task completion","wrong pipeline lifecycle","wrong version lifecycle",
 "completion before start","unrelated stage completion","later mismatched lifecycle","completed run","cancelled run",
] as const)("keeps failed series checkpoint recovery unavailable for %s",async(kind)=>{
 const stored=await failedSeriesHistoryFixture(),metadata=stored.metadata!,events=[...stored.events];let value:HistoryStoredBundle=stored;
 switch(kind){
  case "missing metadata":value={...stored,metadata:undefined};break;
  case "wrong metadata task":value={...stored,metadata:{...metadata,task_id:"task_other"}};break;
  case "wrong metadata creation time":value={...stored,metadata:{...metadata,created_at:"2026-11-11T00:00:01.000Z"}};break;
  case "invalid series input":value={...stored,metadata:{...metadata,input:{}}};break;
  case "missing origin":value={...stored,run:{...stored.run,origin:undefined}};break;
  case "standalone origin":value={...stored,run:{...stored.run,origin:{kind:"standalone"}}};break;
  case "different pipeline":value={...stored,run:{...stored.run,pipeline_id:"short-drama"}};break;
  case "missing progress":value={...stored,events:[]};break;
  case "started only":value={...stored,events:events.filter(row=>row.kind!=="pipeline"||row.event.type!=="stage.completed")};break;
  case "trace completion only":value={...stored,events:events.map((row):TaskEventRecordV1=>row.kind==="pipeline"&&row.event.type==="stage.completed"?{...row,kind:"trace",event:{schema_version:1,sequence:row.event.sequence,timestamp:row.event.timestamp,name:"stage.completed",attributes:{stage:"resolve_series"}}}:row)};break;
  case "foreign task completion":value={...stored,events:events.map(row=>row.kind==="pipeline"&&row.event.type==="stage.completed"?{...row,task_id:"task_other"}:row)};break;
  case "wrong pipeline lifecycle":value={...stored,events:events.map((row):TaskEventRecordV1=>row.kind==="pipeline"&&row.event.type==="pipeline.started"?{...row,event:{...row.event,pipeline_id:"short-drama"}}:row)};break;
  case "wrong version lifecycle":value={...stored,events:events.map((row):TaskEventRecordV1=>row.kind==="pipeline"&&row.event.type==="pipeline.started"?{...row,event:{...row.event,pipeline_version:"2.0.0"}}:row)};break;
  case "completion before start":value={...stored,events:[events[2]!,events[0]!,events[1]!,...events.slice(3)]};break;
  case "unrelated stage completion":value={...stored,events:events.map((row):TaskEventRecordV1=>row.kind==="pipeline"&&row.event.type==="stage.completed"?{...row,event:{...row.event,stage:"plan_visuals"}}:row)};break;
  case "later mismatched lifecycle":{const started=events[0]!;if(started.kind!=="pipeline"||started.event.type!=="pipeline.started")throw Error("Expected pipeline start");value={...stored,events:[...events,{...started,journal_sequence:5,event:{...started.event,sequence:5,type:"pipeline.resumed",pipeline_version:"2.0.0"}}]};break;}
  case "completed run":value={...stored,run:{...stored.run,status:"completed"}};break;
  case "cancelled run":value={...stored,run:{...stored.run,status:"cancelled"}};break;
 }
 expect(projectHistoryBundle(value).summary.resumable).toBe(false);
});

it("retains original series checkpoint recovery after a matching later resume lifecycle",async()=>{
 const stored=await failedSeriesHistoryFixture(),started=stored.events[0]!;
 if(started.kind!=="pipeline"||started.event.type!=="pipeline.started")throw Error("Expected pipeline start");
 const resumed:TaskEventRecordV1={...started,journal_sequence:5,event:{...started.event,sequence:5,type:"pipeline.resumed"}};
 expect(projectHistoryBundle({...stored,events:[...stored.events,resumed]}).summary.resumable).toBe(true);
});

it("keeps incomplete history conservative and preserves existing interrupted recovery",async()=>{
 const stored=await failedSeriesHistoryFixture();
 expect(projectUnavailableHistorySummary(stored.run).resumable).toBe(false);
 const interrupted={...stored.run,status:"interrupted" as const};
 expect(projectUnavailableHistorySummary(interrupted).resumable).toBe(true);
 expect(projectHistoryBundle({...stored,run:interrupted,metadata:undefined,events:[]}).summary.resumable).toBe(true);
});
const TEMPLATE = templateBundleRefSchema.parse({
  digest: "a".repeat(64),
  id: "onepix.1080x1920.image-default",
  version: "1.0.0",
});
const SELECTION = {
  model_id: "fixture-model",
  profile_id: "provider_profile_01j00000000000000000000001",
  provider_id: "fixture-provider",
} as const;

function resource(taskId: TaskId, suffix: string, digest = "b".repeat(64)) {
  return {
    digest,
    id: `res_${suffix.padStart(26, "0")}`,
    schema_version: 1 as const,
    task_id: taskId,
  };
}

function run(
  taskId: TaskId,
  pipelineId: string,
  createdAt: string,
  status: TaskRunV1["status"] = "completed",
  error?: TaskRunV1["error"],
): TaskRunV1 {
  return taskRunSchema.parse({
    created_at: createdAt,
    ...(error === undefined ? {} : { error }),
    pipeline_id: pipelineId,
    pipeline_version: "1.0.0",
    provider_invocation_scope: "direct",
    schema_version: 1,
    status,
    task_id: taskId,
    updated_at: createdAt,
  });
}

function artifact(
  taskId: TaskId,
  path: string,
  kind: "image" | "video",
  digest: string,
): ArtifactRecord {
  return {
    created_at: "2026-08-04T08:00:00.000Z",
    kind,
    path,
    schema_version: 1,
    sha256: digest,
    size: kind === "video" ? 512 : 128,
    task_id: taskId,
  } as ArtifactRecord;
}

function metadata(
  taskId: TaskId,
  input: Record<string, unknown>,
  title?: string,
): TaskMetadata {
  return taskMetadataSchema.parse({
    completed_at: "2026-08-04T08:00:10.000Z",
    created_at: "2026-08-04T08:00:00.000Z",
    input: title === undefined ? input : { ...input, title },
    result: null,
    status: "completed",
    task_id: taskId,
  });
}

function storyboard(taskId: TaskId, title: string) {
  return storyboardSchema.parse({
    completed_at: "2026-08-04T08:00:10.000Z",
    config: {
      media_height: 1920,
      media_width: 1080,
      task_id: taskId,
    },
    final_video_path: "final/video.mp4",
    frames: [
      {
        composed_image_path: "frames/000/composed.png",
        duration: 2.5,
        image_prompt: null,
        index: 1,
        media_type: "image",
        narration: "Second frame",
      },
      {
        composed_image_path: "frames/001/composed.png",
        duration: 1.5,
        image_prompt: null,
        index: 0,
        media_type: "image",
        narration: "First frame",
      },
    ],
    title,
    total_duration: 4,
  });
}

function bundle(
  taskRun: TaskRunV1,
  taskMetadata: TaskMetadata | undefined,
  taskStoryboard = undefined as ReturnType<typeof storyboard> | undefined,
  events: readonly TaskEventRecordV1[] = [],
): HistoryStoredBundle {
  const finalPath = taskStoryboard === undefined
    ? "video/final.mp4"
    : "final/video.mp4";
  return {
    artifacts: [
      artifact(taskRun.task_id, finalPath, "video", "c".repeat(64)),
      artifact(
        taskRun.task_id,
        "frames/000/composed.png",
        "image",
        "d".repeat(64),
      ),
      artifact(
        taskRun.task_id,
        "frames/001/composed.png",
        "image",
        "e".repeat(64),
      ),
    ],
    events,
    metadata: taskMetadata,
    run: taskRun,
    storyboard: taskStoryboard,
  };
}

class FakeHistoryRepository implements DesktopHistoryRepository {
  readonly bundles = new Map<TaskId, HistoryStoredBundle>();
  readonly failingLoads = new Set<TaskId>();
  reconciled = 0;

  async reconcile(): Promise<HistoryReconcileResult> {
    this.reconciled += 1;
    return {
      indexed: this.bundles.size,
      repaired_index: false,
      schema_version: 1,
      skipped_invalid: 0,
    };
  }

  async listRuns(): Promise<readonly TaskRunV1[]> {
    return [...this.bundles.values()].map(({ run: taskRun }) => taskRun);
  }

  async load(taskId: TaskId): Promise<HistoryStoredBundle | undefined> {
    if (this.failingLoads.has(taskId)) {
      throw new Error("fixture read failure");
    }
    return this.bundles.get(taskId);
  }
}

function addBundle(
  repository: FakeHistoryRepository,
  value: HistoryStoredBundle,
): void {
  repository.bundles.set(value.run.task_id, value);
}

describe("desktop history projection", () => {
  it.each(["verified", "tampered", "other task", "previous stage", "ambiguous", "specific message"] as const)(
    "distinguishes old cloud task download failures using the final stage trace (%s)", async variant => {
      const task_id = "task_history_download";
      const timestamp = "2026-08-04T08:00:00.000Z";
      const generic = "Video provider is temporarily unavailable";
      const error = {
        code: "PROVIDER_TRANSIENT", retryable: false,
        message: variant === "specific message" ? "Video metadata verification failed" : generic,
      } as const;
      const body = {
        adapter_id: "aliyun-token-plan", adapter_version: "1.0.0", binding_digest: "b".repeat(64),
        code: "DOWNLOAD_FAILED", event_type: "direct-media.safe-failure", model_id: "happywan",
        phase: "download", provider_id: "aliyun-token-plan", retryable: false, schema_version: 1,
      };
      const digest = createHash("sha256").update("onepix-direct-media-safe-failure-v1\0")
        .update(canonicalProviderJson({ body, task_id })).digest("hex");
      const receipt = { kind: "trace", event: {
        name: body.event_type, attributes: { ...body, observation_digest: variant === "tampered" ? "c".repeat(64) : digest },
      } };
      const rows = [
        { kind: "pipeline", event: { type: "stage.started", stage: "produce_assets" } },
        receipt,
        ...(variant === "previous stage" ? [{ kind: "pipeline", event: { type: "stage.completed", stage: "produce_assets" } }] : []),
        ...(variant === "ambiguous" ? [receipt] : []),
        { kind: "pipeline", event: { type: "pipeline.failed", error } },
      ].map((record, journal_sequence) => taskEventRecordSchema.parse({
        ...record, journal_sequence, schema_version: 1,
        task_id: variant === "other task" && record === receipt ? "task_other" : task_id,
        event: { ...record.event, schema_version: 1, sequence: journal_sequence, timestamp },
      }));
      const stored = bundle(run(task_id, "standard", timestamp, "failed", error), undefined, undefined, rows);
      const detail = projectHistoryBundle(stored);
      expect(detail.terminal_diagnostic).toEqual({
        ...error, message: variant === "verified" ? "Video result download or validation failed" : error.message,
      });
      expect(stored.run.error).toEqual(error);
      expect(detail.summary.resumable).toBe(false);
      expect(detail.cloud_tasks).toBeUndefined();
      expect(detail.allow_cloud_task_lookup).toBe(variant === "verified" ? true : undefined);
      if (variant === "verified") {
        const repository = new FakeHistoryRepository();
        addBundle(repository, stored);
        const { downloaded, result } = cloudFixture(task_id);
        const service = createDesktopHistoryService(repository, undefined, undefined, undefined, {
          cloudTasks: { list: async () => [downloaded], recover: async () => result },
        });
        const recovered = await service.get(task_id, SIGNAL);
        expect(recovered.allow_cloud_task_lookup).toBeUndefined();
        expect(recovered.cloud_tasks).toEqual([downloaded]);
      }
    },
  );

  it("reads cloud task details only on demand and matches the recovered local artifact", async () => {
    const repository = new FakeHistoryRepository();
    const { input, result, downloaded } = cloudFixture("task_history_cloud");
    const { task_id: taskId } = input;
    const stored = bundle(run(taskId, "standard", "2026-08-04T08:00:00.000Z", "interrupted"), undefined);
    const path = `media/${result.artifact.id}.mp4`;
    const media = artifact(taskId, path, "video", result.artifact.digest);
    addBundle(repository, { ...stored, artifacts: [media] });
    const cloudTasks = { list: vi.fn(async () => [downloaded]), recover: vi.fn(async () => result) };
    const service = createDesktopHistoryService(repository, undefined, undefined, undefined, { cloudTasks });
    await service.list({ schema_version: 1, page: 1, page_size: 20, sort: "created_desc" }, SIGNAL);
    expect(cloudTasks.list).not.toHaveBeenCalled();
    expect(await service.recoverDownload(input, SIGNAL)).toEqual(result);
    expect(cloudTasks.recover).toHaveBeenCalledWith(input, SIGNAL);
    const manual = { task_id: taskId, cloud_task_id: downloaded.cloud_task_id };
    await expect(service.recoverDownload(manual, SIGNAL)).resolves.toEqual(result);
    expect(cloudTasks.recover).toHaveBeenCalledWith(manual, SIGNAL);
    expect(await service.get(taskId, SIGNAL)).toMatchObject({
      cloud_tasks: [{ ...downloaded, media: { purpose: "frame_preview", path } }],
    });
    addBundle(repository, { ...stored, artifacts: [{ ...media, path: "video/final.mp4" }] });
    expect((await service.get(taskId, SIGNAL)).cloud_tasks).toEqual([downloaded]);
    addBundle(repository, { ...stored, run: { ...stored.run, status: "completed" }, artifacts: [media] });
    expect((await service.get(taskId, SIGNAL)).cloud_tasks).toEqual([downloaded]);
    cloudTasks.list.mockRejectedValueOnce(new Error("unavailable"));
    expect(await service.get(taskId, SIGNAL)).toMatchObject({ summary: { task_id: taskId } });
  });

  it("groups only currently resolving projects before statistics, sorting, and pagination", async () => {
    const repository = new FakeHistoryRepository();
    const projectA = "project_01k00000000000000000000000";
    const projectB = "project_02k00000000000000000000000";
    const removedProject = "project_03k00000000000000000000000";
    const projectRecords = new Map<string, StoredProjectV1>([
      [projectA, {
        created_at: "2026-08-12T09:00:00.000Z",
        display_name: "Project A",
        project_id: projectA,
        revision: 0,
        root_path: "/trusted/project-a",
        schema_version: 1,
        updated_at: "2026-08-12T09:00:00.000Z",
      }],
      [projectB, {
        created_at: "2026-08-12T09:00:00.000Z",
        display_name: "Project B",
        project_id: projectB,
        revision: 0,
        root_path: "/trusted/project-b",
        schema_version: 1,
        updated_at: "2026-08-12T09:00:00.000Z",
      }],
    ]);
    const workspaces = new Map<TaskId, TaskWorkspaceRecordV1>();
    const usageReads: TaskId[] = [];
    const selectedUsage = {
      active_execution_ms: 125,
      cache_eligible_lookups: 4,
      cache_hits: 3,
      first_response_ms: 42,
      generation_requests: 2,
      input_tokens: 120,
      output_tokens: 48,
      schema_version: 1 as const,
      token_reporting: "complete" as const,
    };
    const fixtures = [
      ["task_group_a_1", "A first", projectA, "completed"],
      ["task_group_a_2", "A second", projectA, "failed"],
      ["task_group_b_1", "B only", projectB, "completed"],
      ["task_group_absent", "Absent workspace", undefined, "completed"],
      ["task_group_removed", "Removed project", removedProject, "cancelled"],
    ] as const;
    for (const [index, [rawTaskId, title, projectId, status]] of fixtures.entries()) {
      const taskId = rawTaskId as TaskId;
      const createdAt = `2026-08-12T09:0${index}:00.000Z`;
      addBundle(repository, bundle(
        run(taskId, "standard", createdAt, status),
        metadata(taskId, createStandardInput({
          mode: "fixed",
          schema_version: 2,
          speech: { mode: "direct", selection: SELECTION },
          text: title,
          text_selection: SELECTION,
          title,
          visual: SELECTION,
        }, { defaultTemplate: TEMPLATE })),
        storyboard(taskId, title),
      ));
      if (projectId !== undefined) {
        workspaces.set(taskId, {
          created_at: createdAt,
          display_title: taskId === "task_group_a_2" ? "Renamed A task" : title,
          output_policy: "project",
          project_id: projectId,
          schema_version: 1,
          task_id: taskId,
          updated_at: createdAt,
        });
      }
    }
    const service = createDesktopHistoryService(
      repository,
      undefined,
      undefined,
      undefined,
      {
        projects: { get: async (projectId) => projectRecords.get(projectId) },
        resourceUsage: {
          load: async (taskId) => {
            usageReads.push(taskId);
            return taskId === "task_group_a_2" ? selectedUsage : undefined;
          },
        },
        workspaces: { load: async (taskId) => workspaces.get(taskId) },
      },
    );

    const projectPage = await service.list({
      group: { kind: "project", project_id: projectA },
      page: 2,
      page_size: 1,
      schema_version: 1,
      sort: "created_asc",
    }, SIGNAL);
    expect(projectPage).toMatchObject({
      page: 2,
      stats: { completed: 1, failed: 1, total: 2 },
      total: 2,
      total_pages: 2,
    });
    expect(projectPage.items).toEqual([
      expect.objectContaining({
        project_id: projectA,
        task_id: "task_group_a_2",
        title: "Renamed A task",
      }),
    ]);
    const projectBPage = await service.list({
      group: { kind: "project", project_id: projectB },
      page: 1,
      page_size: 20,
      schema_version: 1,
      sort: "created_asc",
    }, SIGNAL);
    expect(projectBPage).toMatchObject({
      items: [expect.objectContaining({
        project_id: projectB,
        task_id: "task_group_b_1",
      })],
      stats: { completed: 1, total: 1 },
      total: 1,
    });
    const otherPage = await service.list({
      group: { kind: "other" },
      page: 1,
      page_size: 20,
      schema_version: 1,
      sort: "created_asc",
    }, SIGNAL);
    expect(otherPage.items.map(({ project_id, task_id }) => ({ project_id, task_id })))
      .toEqual([
        { project_id: undefined, task_id: "task_group_absent" },
        { project_id: undefined, task_id: "task_group_removed" },
      ]);
    expect(otherPage.items.find(({ task_id }) => task_id === "task_group_removed"))
      .toMatchObject({ similar_task_available: false });
    expect(otherPage.items.find(({ task_id }) => task_id === "task_group_absent"))
      .toMatchObject({ similar_task_available: false });
    expect(otherPage.stats).toMatchObject({ cancelled: 1, completed: 1, total: 2 });
    expect(usageReads).toEqual([]);
    const renamed = await service.get("task_group_a_2" as TaskId, SIGNAL);
    expect(renamed.summary).toMatchObject({
      project_id: projectA,
      task_id: "task_group_a_2",
      title: "Renamed A task",
    });
    expect(renamed.resource_usage).toEqual(selectedUsage);
    expect(usageReads).toEqual(["task_group_a_2"]);
    await expect(service.get("task_group_removed" as TaskId, SIGNAL))
      .resolves.not.toHaveProperty("creation_preset");
    await expect(service.get("task_group_absent" as TaskId, SIGNAL))
      .resolves.not.toHaveProperty("creation_preset");
  });

  it("fails closed when configured workspace ownership cannot be read", async () => {
    const repository = new FakeHistoryRepository();
    const taskId = "task_workspace_read_failed" as TaskId;
    addBundle(repository, bundle(
      run(taskId, "image-to-video", "2026-08-12T09:00:00.000Z"),
      metadata(taskId, createImageToVideoInput({
        images: [resource(taskId, "7")],
        prompt: "Move slowly",
        schema_version: 2,
        selection: SELECTION,
      })),
    ));
    const service = createDesktopHistoryService(
      repository,
      undefined,
      undefined,
      undefined,
      { workspaces: { load: async () => { throw new Error("read failed"); } } },
    );

    await expect(service.list({
      group: { kind: "other" },
      page: 1,
      page_size: 20,
      schema_version: 1,
      sort: "created_desc",
    }, SIGNAL)).resolves.toMatchObject({
      items: [expect.objectContaining({ similar_task_available: false, task_id: taskId })],
    });
    await expect(service.get(taskId, SIGNAL))
      .resolves.not.toHaveProperty("creation_preset");
  });

  it("applies search and status filters before statistics", async () => {
    const repository = new FakeHistoryRepository();
    for (const [taskId, title, status] of [
      ["task_filtered_completed", "Selected", "completed"],
      ["task_filtered_failed", "Selected", "failed"],
      ["task_filtered_other", "Not selected", "completed"],
    ] as const) {
      addBundle(repository, bundle(
        run(taskId as TaskId, "standard", "2026-08-12T09:00:00.000Z", status),
        metadata(taskId as TaskId, createStandardInput({
          mode: "fixed",
          schema_version: 2,
          speech: { mode: "direct", selection: SELECTION },
          text: title,
          text_selection: SELECTION,
          title,
          visual: SELECTION,
        }, { defaultTemplate: TEMPLATE })),
      ));
    }
    const page = await createDesktopHistoryService(repository).list({
      page: 1,
      page_size: 20,
      schema_version: 1,
      search: "Selected",
      sort: "created_desc",
      status: "failed",
    }, SIGNAL);

    expect(page.stats).toMatchObject({ completed: 0, failed: 1, total: 1 });
    expect(page.total).toBe(1);
  });

  it("projects the five current pipelines, both Standard modes, and an unknown pipeline", async () => {
    const repository = new FakeHistoryRepository();
    const standardGenerateId = "task_standard_generate" as TaskId;
    const standardFixedId = "task_standard_fixed" as TaskId;
    const assetId = "task_asset_history" as TaskId;
    const digitalId = "task_digital_history" as TaskId;
    const imageId = "task_i2v_history" as TaskId;
    const actionId = "task_action_history" as TaskId;
    const unknownId = "task_unknown_pipeline" as TaskId;

    const standardGenerate = createStandardInput({
      mode: "generate",
      schema_version: 2,
      speech: { mode: "direct", selection: SELECTION },
      text: "Generate a video",
      text_selection: SELECTION,
      title: "Generated story",
      visual: SELECTION,
    }, { defaultTemplate: TEMPLATE });
    const standardFixed = createStandardInput({
      mode: "fixed",
      schema_version: 2,
      speech: { mode: "direct", selection: SELECTION },
      text: "Fixed narration",
      text_selection: SELECTION,
      visual: { mode: "none" },
    }, { defaultTemplate: TEMPLATE });
    const assetInput = createAssetBasedInput({
      analysis_selection: SELECTION,
      assets: [{
        display_name: "cover.png",
        kind: "image",
        resource: resource(assetId, "1"),
      }],
      schema_version: 2,
      speech: { mode: "direct", selection: SELECTION },
      text_selection: SELECTION,
      title: "Asset story",
    }, { defaultTemplate: TEMPLATE });
    const digitalInput = createDigitalHumanInput({
      character: resource(digitalId, "2", "2".repeat(64)),
      mode: "product",
      presenter: { selection: SELECTION },
      product: resource(digitalId, "3", "3".repeat(64)),
      product_name: "Product presenter",
      schema_version: 2,
      speech: { mode: "direct", selection: SELECTION },
      text_selection: SELECTION,
      video: { selection: SELECTION },
    });
    const imageInput = createImageToVideoInput({
      images: [resource(imageId, "4")],
      prompt: "Move gently",
      schema_version: 2,
      selection: SELECTION,
    });
    const actionInput = createActionTransferInput({
      character_image: resource(actionId, "5", "5".repeat(64)),
      prompt: "Match motion",
      reference_video: resource(actionId, "6", "6".repeat(64)),
      schema_version: 2,
      selection: SELECTION,
    });

    addBundle(repository, bundle(
      run(standardGenerateId, "standard", "2026-08-04T08:07:00.000Z"),
      metadata(standardGenerateId, standardGenerate),
      storyboard(standardGenerateId, "Generated story"),
    ));
    addBundle(repository, bundle(
      run(standardFixedId, "standard", "2026-08-04T08:06:00.000Z"),
      metadata(standardFixedId, standardFixed),
      storyboard(standardFixedId, "Fixed story"),
    ));
    addBundle(repository, bundle(
      run(assetId, "asset-based", "2026-08-04T08:05:00.000Z"),
      metadata(assetId, assetInput),
      storyboard(assetId, "Asset story"),
    ));
    addBundle(repository, bundle(
      run(digitalId, "digital-human", "2026-08-04T08:04:00.000Z"),
      metadata(digitalId, digitalInput),
    ));
    addBundle(repository, bundle(
      run(imageId, "image-to-video", "2026-08-04T08:03:00.000Z"),
      metadata(imageId, imageInput),
    ));
    addBundle(repository, bundle(
      run(actionId, "action-transfer", "2026-08-04T08:02:00.000Z"),
      metadata(actionId, actionInput),
    ));
    addBundle(repository, bundle(
      run(unknownId, "custom.pipeline", "2026-08-04T08:01:00.000Z"),
      metadata(unknownId, { title: "Untitled task" }),
      storyboard(unknownId, "Untitled task"),
    ));

    const service = createDesktopHistoryService(repository);
    const page = await service.list({
      group: { kind: "other" },
      page: 1,
      page_size: 20,
      schema_version: 1,
      sort: "created_desc",
    }, SIGNAL);

    expect(page.items.map(({ title }) => title)).toEqual([
      "Generated story",
      "Fixed story",
      "Asset story",
      "Product presenter",
      "Image to Video",
      "Action Transfer",
      "Untitled task",
    ]);
    const factKeys = await Promise.all(page.items.map(async ({ task_id }) =>
      (await service.get(task_id, SIGNAL)).facts.map(({ key }) => key)));
    expect(factKeys[0]).toEqual(expect.arrayContaining([
      "mode",
      "model_id",
      "provider_id",
      "template_id",
    ]));
    expect(factKeys[1]).toContain("split_mode");
    expect(factKeys[2]).toContain("resource_count");
    expect(factKeys[3]).toContain("mode");
    expect(factKeys[4]).toContain("source_kind");
    expect(factKeys[5]).toContain("source_kind");
    expect(factKeys[6]).toEqual([]);
    await expect(service.get(standardGenerateId, SIGNAL)).resolves.toMatchObject({
      creation_preset: {
        draft: {
          kind: "script",
          text: "Generate a video",
          title: "Generated story",
        },
        kind: "script",
        source_task_id: standardGenerateId,
      },
    });
    await expect(service.get(unknownId, SIGNAL)).resolves.not.toHaveProperty(
      "creation_preset",
    );
    expect(page.items[6]).toMatchObject({
      pipeline_id: "custom.pipeline",
      task_id: unknownId,
    });
    expect(page.items[6]).not.toHaveProperty("project_id");
    expect(page.items[0]).toMatchObject({
      duration_seconds: 4,
      frame_count: 2,
      similar_task_available: true,
    });
    expect(page.items[6]?.similar_task_available).toBe(false);
    expect(JSON.stringify(await service.get(assetId, SIGNAL))).not.toContain(
      "cover.png",
    );
  });

  it("filters, searches, sorts, paginates, and counts deterministically", async () => {
    const repository = new FakeHistoryRepository();
    for (const [index, title, status] of [
      [0, "Alpha", "completed"],
      [1, "Beta", "failed"],
      [2, "Gamma", "completed"],
      [3, "Delta", "completed"],
    ] as const) {
      const taskId = `task_query_${index}` as TaskId;
      const taskRun = run(
        taskId,
        "standard",
        `2026-08-04T08:0${index}:00.000Z`,
        status,
      );
      addBundle(repository, bundle(
        taskRun,
        metadata(taskId, createStandardInput({
          mode: "fixed",
          schema_version: 2,
          speech: { mode: "direct", selection: SELECTION },
          text: title,
          text_selection: SELECTION,
          title,
          visual: { mode: "none" },
        }, { defaultTemplate: TEMPLATE })),
        storyboard(taskId, title),
      ));
    }
    const service = createDesktopHistoryService(repository);

    const page = await service.list({
      page: 2,
      page_size: 2,
      pipeline_id: "standard",
      schema_version: 1,
      sort: "updated_asc",
    }, SIGNAL);
    expect(page.items.map(({ title }) => title)).toEqual(["Gamma", "Delta"]);
    expect(page).toMatchObject({
      page: 2,
      stats: { completed: 3, failed: 1, total: 4 },
      total: 4,
      total_pages: 2,
    });
    const sortedTitles = async (
      sort: "created_asc" | "created_desc" | "updated_asc" | "updated_desc",
    ) => (await service.list({
      page: 1,
      page_size: 20,
      schema_version: 1,
      sort,
    }, SIGNAL)).items.map(({ title }) => title);
    await expect(sortedTitles("created_asc")).resolves.toEqual([
      "Alpha",
      "Beta",
      "Gamma",
      "Delta",
    ]);
    await expect(sortedTitles("updated_asc")).resolves.toEqual([
      "Alpha",
      "Beta",
      "Gamma",
      "Delta",
    ]);
    await expect(sortedTitles("created_desc")).resolves.toEqual([
      "Delta",
      "Gamma",
      "Beta",
      "Alpha",
    ]);
    await expect(sortedTitles("updated_desc")).resolves.toEqual([
      "Delta",
      "Gamma",
      "Beta",
      "Alpha",
    ]);
    await expect(service.list({
      page: 3,
      page_size: 2,
      schema_version: 1,
      sort: "created_asc",
    }, SIGNAL)).resolves.toMatchObject({
      items: [],
      page: 3,
      total: 4,
      total_pages: 2,
    });
    await expect(service.list({
      page: 1,
      page_size: 20,
      schema_version: 1,
      search: "beta",
      sort: "created_desc",
      status: "failed",
    }, SIGNAL)).resolves.toMatchObject({
      items: [expect.objectContaining({ title: "Beta" })],
      total: 1,
    });
    await expect(service.list({
      page: 1,
      page_size: 20,
      schema_version: 1,
      sort: "created_desc",
      status: "failed",
    }, SIGNAL)).resolves.toMatchObject({
      stats: { completed: 0, failed: 1, total: 1 },
      total: 1,
      total_pages: 1,
    });
    await expect(service.list({
      page: 1,
      page_size: 20,
      schema_version: 1,
      search: "standard",
      sort: "created_desc",
    }, SIGNAL)).resolves.toMatchObject({
      items: [],
      total: 0,
      total_pages: 0,
    });
  });

  it("projects ordered verified media and never leaks raw stored values", async () => {
    const repository = new FakeHistoryRepository();
    const taskId = "task_safe_projection" as TaskId;
    const taskRun = run(taskId, "unknown-legacy", "2026-08-04T08:00:00.000Z");
    const unsafeMetadata = taskMetadataSchema.parse({
      completed_at: "2026-08-04T08:00:10.000Z",
      config: { provider_snapshot: { api_key: "provider-secret" } },
      created_at: "2026-08-04T08:00:00.000Z",
      input: {
        authorization: "Bearer provider-secret",
        credential: "provider-secret",
        external_task: "external-secret",
        title: "/Users/example/private-task",
      },
      result: { signed_url: "https://example.test/final?token=secret" },
      status: "completed",
      task_id: taskId,
    });
    addBundle(repository, bundle(
      taskRun,
      unsafeMetadata,
      storyboard(taskId, "/Users/example/private-task"),
    ));
    const service = createDesktopHistoryService(repository);

    const detail = await service.get(taskId, SIGNAL);
    expect(detail.summary.title).toBe("Untitled task");
    expect(detail.facts).toEqual([]);
    expect(detail.frames.map(({ index }) => index)).toEqual([0, 1]);
    expect(detail.frames[0]?.media).toMatchObject({
      digest: "e".repeat(64),
      path: "frames/001/composed.png",
      purpose: "frame_preview",
      task_id: taskId,
    });
    expect(detail.final_media).toMatchObject({
      digest: "c".repeat(64),
      purpose: "final_playback",
      task_id: taskId,
    });
    expect(JSON.stringify(detail)).not.toMatch(
      /\/Users\/|api[_-]?key|bearer|external_task|provider-secret|signed_url|token=|events\.ndjson/iu,
    );
  });

  it("projects verified MP4 frame previews without confusing them with final playback", async () => {
    const repository = new FakeHistoryRepository();
    const taskId = "task_video_frame_history" as TaskId;
    const taskRun = run(taskId, "standard", "2026-08-04T08:00:00.000Z");
    const taskStoryboard = storyboardSchema.parse({
      ...storyboard(taskId, "Video frame history"),
      frames: [{
        duration: 3,
        image_prompt: null,
        index: 0,
        media_type: "video",
        narration: "Verified video preview",
        video_path: "frames/000/clip.mp4",
      }],
      total_duration: 3,
    });
    const stored = bundle(taskRun, metadata(taskId, {}), taskStoryboard);
    addBundle(repository, {
      ...stored,
      artifacts: [
        ...stored.artifacts,
        artifact(
          taskId,
          "frames/000/clip.mp4",
          "video",
          "f".repeat(64),
        ),
      ],
    });

    const projected = await createDesktopHistoryService(repository).get(taskId, SIGNAL);

    expect(projected.frames[0]).toMatchObject({
      media: {
        digest: "f".repeat(64),
        media_type: "video/mp4",
        path: "frames/000/clip.mp4",
        purpose: "frame_preview",
      },
      media_kind: "video",
    });
    expect(projected.final_media).toMatchObject({
      path: "final/video.mp4",
      purpose: "final_playback",
    });
  });

  it("sanitizes terminal diagnostics and marks missing completed facts", async () => {
    const repository = new FakeHistoryRepository();
    const failedId = "task_failed_history" as TaskId;
    const missingId = "task_missing_history" as TaskId;
    addBundle(repository, bundle(
      run(failedId, "standard", "2026-08-04T08:00:00.000Z", "failed", {
        code: "WORKFLOW_FAILED",
        message: "Failed at /Users/example/task",
        retryable: false,
      }),
      undefined,
    ));
    addBundle(repository, bundle(
      run(missingId, "standard", "2026-08-04T08:01:00.000Z"),
      undefined,
    ));
    const service = createDesktopHistoryService(repository);

    await expect(service.get(failedId, SIGNAL)).resolves.toMatchObject({
      summary: {
        diagnostic_code: "WORKFLOW_FAILED",
        persistence_warning: false,
      },
      terminal_diagnostic: {
        code: "WORKFLOW_FAILED",
        message: "Task failed",
        retryable: false,
      },
    });
    await expect(service.get(missingId, SIGNAL)).resolves.toMatchObject({
      summary: { persistence_warning: true },
      warnings: ["Some task history could not be saved"],
    });
  });

  it("delegates reconciliation and returns fixed missing-task errors", async () => {
    const repository = new FakeHistoryRepository();
    const service = createDesktopHistoryService(repository);
    await expect(service.reconcile(SIGNAL)).resolves.toMatchObject({ indexed: 0 });
    expect(repository.reconciled).toBe(1);
    await expect(service.get("task_missing" as TaskId, SIGNAL)).rejects.toEqual({
      code: "CONFIG_MISSING",
      message: "History task is unavailable",
      retryable: false,
    });
  });

  it("delegates validated export grants without exposing the destination", async () => {
    const repository = new FakeHistoryRepository();
    const calls: unknown[] = [];
    const result = {
      display_name: "history.zip",
      schema_version: 1 as const,
      status: "exported" as const,
    };
    const service = createDesktopHistoryService(repository, {
      async export(grant, signal) {
        calls.push({ grant, signal });
        return result;
      },
    });
    const grant = {
      destination_path: "/Users/example/history.zip",
      expires_at: "2026-08-04T08:05:00.000Z",
      grant_id: `history_grant_${"b".repeat(32)}` as const,
      replace: false,
      schema_version: 1 as const,
      task_id: "task_export_history" as TaskId,
    };

    await expect(service.exportTask(grant, SIGNAL)).resolves.toEqual(result);
    expect(calls).toEqual([{ grant, signal: SIGNAL }]);
    expect(JSON.stringify(result)).not.toContain(grant.destination_path);
  });

  it("delegates validated video save grants without exposing the destination", async () => {
    const repository = new FakeHistoryRepository();
    const calls: unknown[] = [];
    const result = {
      display_name: "history.mp4",
      schema_version: 1 as const,
      status: "saved" as const,
    };
    const service = createDesktopHistoryService(
      repository,
      undefined,
      undefined,
      {
        async save(grant, signal) {
          calls.push({ grant, signal });
          return result;
        },
      },
    );
    const grant = {
      destination_path: "/Users/example/history.mp4",
      expires_at: "2026-08-04T08:05:00.000Z",
      grant_id: `history_grant_${"c".repeat(32)}` as const,
      replace: false,
      schema_version: 1 as const,
      task_id: "task_save_history" as TaskId,
    };

    await expect(service.saveVideo(grant, SIGNAL)).resolves.toEqual(result);
    expect(calls).toEqual([{ grant, signal: SIGNAL }]);
    expect(JSON.stringify(result)).not.toContain(grant.destination_path);
  });

  it("retries private trash before reconciliation and delegates deletion", async () => {
    const repository = new FakeHistoryRepository();
    const calls: string[] = [];
    repository.reconcile = async () => {
      calls.push("reconcile");
      return {
        indexed: 0,
        repaired_index: false,
        schema_version: 1,
        skipped_invalid: 0,
      };
    };
    const taskId = "task_delete_history" as TaskId;
    const service = createDesktopHistoryService(
      repository,
      undefined,
      {
        async cleanupTrash() {
          calls.push("cleanup");
          return {};
        },
        async delete(id) {
          calls.push(`delete:${id}`);
          return { schema_version: 1, status: "deleted", task_id: id };
        },
      },
    );

    await service.reconcile(SIGNAL);
    await expect(service.deleteTask(taskId, SIGNAL)).resolves.toEqual({
      schema_version: 1,
      status: "deleted",
      task_id: taskId,
    });
    expect(calls).toEqual(["cleanup", "reconcile", `delete:${taskId}`]);
  });

  it("keeps list results available when one task bundle cannot be read", async () => {
    const repository = new FakeHistoryRepository();
    const healthyId = "task_healthy_history" as TaskId;
    const damagedId = "task_damaged_history" as TaskId;
    addBundle(repository, bundle(
      run(healthyId, "standard", "2026-08-04T08:00:00.000Z"),
      metadata(healthyId, createStandardInput({
        mode: "fixed",
        schema_version: 2,
        speech: { mode: "direct", selection: SELECTION },
        text: "Healthy",
        text_selection: SELECTION,
        title: "Healthy",
        visual: { mode: "none" },
      }, { defaultTemplate: TEMPLATE })),
    ));
    addBundle(repository, bundle(
      run(damagedId, "asset-based", "2026-08-04T08:01:00.000Z"),
      undefined,
    ));
    repository.failingLoads.add(damagedId);

    const page = await createDesktopHistoryService(repository).list({
      page: 1,
      page_size: 20,
      schema_version: 1,
      sort: "created_asc",
    }, SIGNAL);

    expect(page.items).toEqual([
      expect.objectContaining({
        persistence_warning: false,
        task_id: healthyId,
        title: "Healthy",
      }),
      expect.objectContaining({
        diagnostic_code: "STORAGE_FAILED",
        persistence_warning: true,
        task_id: damagedId,
        title: "Asset-based Video",
      }),
    ]);
  });
});

function compositionHistoryFixture() {
  const taskId = "task_creation_composition" as TaskId;
  const finalId = `art_${"v".repeat(26)}`;
  const finalPath = `media/${finalId}.mp4`;
  const output = {
    schema_version: 1,
    task_id: taskId,
    pipeline: { id: "creation.compose", version: "1.0.0" },
    final_video: { schema_version: 1, task_id: taskId, id: finalId, digest: "c".repeat(64), kind: "video" },
    thumbnail: { schema_version: 1, task_id: taskId, id: `art_${"i".repeat(26)}`, digest: "d".repeat(64), kind: "image" },
    receipt_ref: resource(taskId, "receipt"),
    work: { id: "authored", revision: 17, digest: "e".repeat(64) },
    variant: { id: "authored", revision: 0, purpose: "preview", policy_version: "composition-v1" },
    probe: { format: { duration: 3, format_name: "mp4" }, streams: [{ codec_type: "video", codec_name: "h264", width: 1080, height: 1920, pixel_format: "yuv420p", r_frame_rate: "30/1" }] },
    evidence: { schema_version: 1, work: { id: "authored", revision: 17 }, video: { width: 1080, height: 1920, frames: 90, fps: { numerator: 30, denominator: 1 } }, audio: null, motion: [], sources: [], rasters: [] },
  };
  const captured = { ...metadata(taskId, {
    schema_version: 1, intent: { execution_id: "history_execution", owner: { kind: "creation", admission_id: "composition_history" } },
    expected_owner_digest: "a".repeat(64),
  }), result: output };
  const base = bundle(run(taskId, "creation.compose", captured.created_at), captured);
  const event = { journal_sequence: 0, schema_version: 1 as const, task_id: taskId, kind: "pipeline" as const,
    event: { schema_version: 1 as const, sequence: 0, timestamp: "2026-08-04T08:00:01.000Z", type: "pipeline.completed" as const, output } };
  const stored = { ...base, metadata: captured, artifacts: [...base.artifacts, artifact(taskId, finalPath, "video", "c".repeat(64))], events: [event] };
  return { taskId, finalPath, output, event, stored };
}

it("projects the exact completed creation output into history playback and refuses substituted refs", async () => {
  const { taskId, finalPath, output, event, stored } = compositionHistoryFixture();
  const repository = new FakeHistoryRepository();
  addBundle(repository, { ...stored, metadata: undefined });
  const service = createDesktopHistoryService(repository);
  const projected = await service.get(taskId, SIGNAL);
  expect(projected.final_media).toMatchObject({ task_id: taskId, digest: "c".repeat(64), path: finalPath });
  expect(projected.summary).toMatchObject({ duration_seconds: 3, has_final_video: true });
  for (const altered of [
    { ...output, task_id: "task_other_owner" },
    { ...output, final_video: { ...output.final_video, digest: "f".repeat(64) } },
    { ...output, final_video: { ...output.final_video, id: `art_${"x".repeat(26)}` } },
  ]) {
    addBundle(repository, { ...stored, events: [{ ...event, event: { ...event.event, output: altered } }] });
    expect((await service.get(taskId, SIGNAL)).final_media).toBeUndefined();
  }
});

it("offers exact finalized composition resume without declaring a failed run complete", () => {
  const { taskId, event, stored } = compositionHistoryFixture();
  const failure = { code: "WORKFLOW_FAILED", message: "Pipeline execution failed", retryable: false } as const;
  const original = { ...stored.run, status: "failed" as const, error: failure, updated_at: "2026-08-04T08:00:12.000Z",
    origin: { kind: "creation" as const, operation_id: "history_compose", task_session_id: `task_session_${"r".repeat(26)}` as const } };
  const events: readonly TaskEventRecordV1[] = [
    { ...event, event: { schema_version: 1, sequence: 0, timestamp: event.event.timestamp, type: "pipeline.started", pipeline_id: "creation.compose", pipeline_version: "1.0.0" } },
    { ...event, journal_sequence: 1, event: { schema_version: 1, sequence: 1, timestamp: "2026-08-04T08:00:11.000Z", type: "stage.completed", stage: "finalize" } },
    { ...event, journal_sequence: 2, event: { schema_version: 1, sequence: 2, timestamp: original.updated_at, type: "pipeline.failed", error: failure } },
  ];
  const failed: HistoryStoredBundle = { ...stored, run: original, events };
  const detail = projectHistoryBundle(failed);
  expect(detail.summary).toMatchObject({ task_id: taskId, status: "failed", resumable: true, has_final_video: false });
  expect(detail.terminal_diagnostic).toEqual(failure);
  expect(detail.final_media).toBeUndefined();

  for (const altered of [
    { ...failed, run: { ...original, pipeline_id: "standard" } },
    { ...failed, run: { ...original, origin: { kind: "standalone" as const } } },
    { ...failed, metadata: undefined },
    { ...failed, metadata: { ...stored.metadata, task_id: "task_other" } },
    { ...failed, artifacts: stored.artifacts.slice(0, -1) },
    { ...failed, events: [events[0]!, events[2]!] },
    { ...failed, events: [events[0]!, { ...events[1]!, task_id: "task_other" }, events[2]!] },
    { ...failed, events: [...events, event] },
  ]) expect(projectHistoryBundle(altered).summary.resumable).toBe(false);
});

it("projects compact composition completion only with the matching original terminal capture", () => {
  const { taskId, finalPath, output, event, stored } = compositionHistoryFixture();
  const compact = { ...output, evidence: { receipt_digest: output.receipt_ref.digest } };
  const completed = { ...stored, events: [{ ...event, event: { ...event.event, output: compact } }] };
  expect(projectHistoryBundle(completed).final_media).toMatchObject({ task_id: taskId, path: finalPath, digest: output.final_video.digest });
  expect(projectHistoryBundle({ ...completed, metadata: undefined }).final_media).toBeUndefined();
  expect(projectHistoryBundle({ ...completed, metadata: {
    ...stored.metadata, result: { ...output, work: { ...output.work, revision: output.work.revision + 1 } },
  } }).final_media).toBeUndefined();
});

it.each(["artifact-ID", "retained export"] as const)("uses the published short-drama %s final for playback and save after a recovered failure", async (publicationKind) => {
  const taskId = "task_short_drama_history" as TaskId;
  const taskRun = run(taskId, "short-drama", "2026-08-04T08:00:00.000Z");
  const finalId = `art_${"a".repeat(26)}`;
  const finalPath = publicationKind === "retained export" ? `production/media/${"c".repeat(64)}.mp4` : `media/${finalId}.mp4`;
  const final = artifact(taskId, finalPath, "video", "c".repeat(64));
  const finalRef = { schema_version: 1, task_id: taskId, id: finalId, digest: final.sha256, kind: "video" };
  const output = {
    schema_version: 1,
    task_id: taskId,
    pipeline: { id: "short-drama", version: "1.0.0" },
    final_video: finalRef,
    thumbnail: { schema_version: 1, task_id: taskId, id: `art_${"b".repeat(26)}`, digest: "d".repeat(64), kind: "image" },
    snapshot: resource(taskId, "snapshot"),
    publication: resource(taskId, "publication"),
    work: resource(taskId, "work"),
    assessment: resource(taskId, "assessment"),
    media_summary: {
      format: { duration: 5, format_name: "mp4" },
      streams: [{ codec_type: "video", codec_name: "h264", width: 1080, height: 1920, pixel_format: "yuv420p", r_frame_rate: "30/1" }],
    },
    inventory: [{
      artifact: finalRef,
      frame_index: null,
      operation: "final",
      path: finalPath,
      size_bytes: final.size,
      generation_receipt: resource(taskId, publicationKind === "retained export" ? "publication" : "receipt"),
    }],
  };
  const base = bundle(taskRun, metadata(taskId, {}));
  const failed = {
    journal_sequence: 0, schema_version: 1, task_id: taskId, kind: "pipeline",
    event: {
      schema_version: 1, sequence: 0, timestamp: "2026-08-04T08:00:01.000Z", type: "pipeline.failed",
      error: { code: "PROVIDER_TRANSIENT", message: "Video provider is temporarily unavailable", retryable: true },
    },
  } as const;
  const completed = {
    journal_sequence: 1, schema_version: 1, task_id: taskId, kind: "pipeline",
    event: { schema_version: 1, sequence: 1, timestamp: "2026-08-04T08:00:10.000Z", type: "pipeline.completed", output },
  } as const;
  const stored = { ...base, artifacts: [...base.artifacts, final], events: [failed, completed] };
  const repository = new FakeHistoryRepository();
  addBundle(repository, stored);
  const service = createDesktopHistoryService(repository);
  expect(await service.get(taskId, SIGNAL)).toMatchObject({
    final_media: { task_id: taskId, digest: final.sha256, path: finalPath, purpose: "final_playback" },
    summary: { status: "completed", duration_seconds: 5, has_final_video: true, diagnostic_code: null },
    terminal_diagnostic: null,
  });
  expect(resolveHistoryFinalVideoArtifact(stored)).toEqual(final);

  const running = { ...stored, run: { ...taskRun, status: "running" as const }, events: [failed] };
  addBundle(repository, running);
  expect((await service.get(taskId, SIGNAL)).terminal_diagnostic).toBeNull();

  for (const replacement of [
    { ...final, task_id: "task_other_owner" },
    { ...final, sha256: "f".repeat(64) },
    { ...final, size: final.size + 1 },
    { ...final, kind: "image" },
  ]) {
    const substituted = { ...stored, artifacts: [...base.artifacts, replacement] };
    addBundle(repository, substituted);
    expect((await service.get(taskId, SIGNAL)).final_media).toBeUndefined();
    expect(resolveHistoryFinalVideoArtifact(substituted)).toBeUndefined();
  }

  for (const path of [`production/media/${"f".repeat(64)}.mp4`, `production/media/${final.sha256}.mov`]) {
    const substituted = {
      ...stored,
      artifacts: [...base.artifacts, { ...final, path }],
      events: [failed, { ...completed, event: { ...completed.event, output: { ...output,
        inventory: output.inventory.map(item => ({ ...item, path })),
      } } }],
    };
    addBundle(repository, substituted);
    expect((await service.get(taskId, SIGNAL)).final_media).toBeUndefined();
    expect(resolveHistoryFinalVideoArtifact(substituted)).toBeUndefined();
  }
});

it("projects style execution only for the final media of its original completed task",async()=>{
 const {projectHistoryBundle}=await import("../src/utility/history/project-history.js");
 const taskId="task_style_effect_history",taskRun=run(taskId,"standard","2026-10-16T00:00:00Z"),saved=metadata(taskId,{});
 const report={schema_version:1,kind:"style-local-execution",root:{kind:"style",id:"preset",scope:{kind:"global"},revision:2,digest:"a".repeat(64)},task_id:taskId,plan_digest:"b".repeat(64),composition_receipt:{schema_version:1,id:`res_${"a".repeat(26)}`,task_id:taskId,digest:"b".repeat(64)},output:{schema_version:1,id:`art_${"a".repeat(26)}`,task_id:taskId,kind:"video",digest:"c".repeat(64)},shots:[{shot_id:"shot_1",effects:[{path:"layout",importance:"required",execution:"applied",mechanism:"local-render",reason:"Verified original composition",visual_assessment:"not-assessed"}]}],visual_assessment:"not-assessed"};
 saved.result={style_effects:report};const value=bundle(taskRun,saved);
 expect(projectHistoryBundle(value).style_execution).toMatchObject({layout_shots:1,visual_assessment:"not-assessed"});
 report.output.digest="f".repeat(64);expect(projectHistoryBundle(value).style_execution).toBeUndefined();
 report.output.digest="c".repeat(64);report.task_id="task_another";expect(projectHistoryBundle(value).style_execution).toBeUndefined();
 report.task_id=taskId;report.root.kind="knowledge";expect(projectHistoryBundle(value).style_execution).toBeUndefined();
});
