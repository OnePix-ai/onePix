import {
  createActionTransferInput,
  createAssetBasedInput,
  createDigitalHumanInput,
  createImageToVideoInput,
  createStandardInput,
} from "@onepix/application";
import {
  taskMetadataSchema,
  taskRunSchema,
  templateBundleRefSchema,
  type TaskId,
} from "@onepix/domain";
import type { HistoryStoredBundle } from "@onepix/persistence";
import { describe, expect, it } from "vitest";

import { projectTaskCreationPreset } from
  "../src/utility/history/task-creation-preset.js";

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

function resource(taskId: TaskId, suffix: string) {
  return {
    digest: suffix.repeat(64),
    id: `res_${suffix.repeat(26)}`,
    schema_version: 1 as const,
    task_id: taskId,
  };
}

function bundle(
  taskId: TaskId,
  pipelineId: string,
  input: Record<string, unknown>,
): HistoryStoredBundle {
  return {
    artifacts: [],
    events: [],
    metadata: taskMetadataSchema.parse({
      completed_at: "2026-08-20T08:00:10.000Z",
      created_at: "2026-08-20T08:00:00.000Z",
      input,
      result: { final_video_path: "/must/not/be/copied.mp4" },
      status: "completed",
      task_id: taskId,
    }),
    run: taskRunSchema.parse({
      created_at: "2026-08-20T08:00:00.000Z",
      pipeline_id: pipelineId,
      pipeline_version: "1.0.0",
      provider_invocation_scope: "direct",
      schema_version: 1,
      status: "completed",
      task_id: taskId,
      updated_at: "2026-08-20T08:00:10.000Z",
    }),
    storyboard: undefined,
  };
}

describe("history task creation preset projection", () => {
  it("projects only reusable standard parameters and reports omitted task resources", () => {
    const taskId = "task_similar_standard" as TaskId;
    const input = createStandardInput({
      bgm: {
        mode: "loop",
        music: resource(taskId, "b"),
        volume: 0.4,
      },
      mode: "fixed",
      schema_version: 2,
      speech: {
        mode: "direct",
        reference_audio: resource(taskId, "c"),
        selection: SELECTION,
        speed: 1.4,
      },
      split_mode: "sentence",
      text: "复用这段脚本",
      text_selection: SELECTION,
      title: "春季发布",
      video_fps: 25,
      visual: { mode: "none", max_prompt_words: 50, min_prompt_words: 20 },
    }, { defaultTemplate: TEMPLATE });

    const preset = projectTaskCreationPreset(
      bundle(taskId, "standard", input),
      {
        display_title: "项目中的春季发布",
        project_id: "project_01j00000000000000000000001",
      },
    );

    expect(preset).toMatchObject({
      configuration: {
        kind: "script",
        speech: { mode: "direct", speed: 1.4 },
        visual: { mode: "none" },
      },
      draft: {
        bgm_mode: "loop",
        bgm_volume: 0.4,
        fps: 25,
        kind: "script",
        split_mode: "sentence",
        text: "复用这段脚本",
        title: "春季发布",
      },
      kind: "script",
      project_id: "project_01j00000000000000000000001",
      source_task_id: taskId,
      source_display_title: "项目中的春季发布",
      warnings: ["bgm_resource_omitted", "reference_audio_omitted"],
    });
    expect(JSON.stringify(preset)).not.toContain(resource(taskId, "b").id);
    expect(JSON.stringify(preset)).not.toContain("/must/not/be/copied.mp4");
  });

  it("supports all current reusable pipelines and rejects legacy or invalid input", () => {
    const cases = [
      [
        "task_similar_assets",
        "asset-based",
        "assets",
        createAssetBasedInput({
          analysis_selection: SELECTION,
          assets: [{
            display_name: "cover.png",
            kind: "image",
            resource: resource("task_similar_assets" as TaskId, "d"),
          }],
          execution: { runninghub_concurrency: 4 },
          intent: "产品介绍",
          schema_version: 2,
          speech: { mode: "direct", selection: SELECTION },
          text_selection: SELECTION,
          title: "资产视频",
        }, { defaultTemplate: TEMPLATE }),
      ],
      [
        "task_similar_avatar",
        "digital-human",
        "avatar",
        createDigitalHumanInput({
          character: resource("task_similar_avatar" as TaskId, "e"),
          mode: "custom",
          schema_version: 2,
          script: "口播脚本",
          speech: { mode: "direct", selection: SELECTION },
          text_selection: SELECTION,
          video: { selection: SELECTION },
        }),
      ],
      [
        "task_similar_motion",
        "image-to-video",
        "motion",
        createImageToVideoInput({
          images: [resource("task_similar_motion" as TaskId, "f")],
          prompt: "缓慢推进",
          schema_version: 2,
          selection: SELECTION,
        }),
      ],
      [
        "task_similar_transfer",
        "action-transfer",
        "transfer",
        createActionTransferInput({
          character_image: resource("task_similar_transfer" as TaskId, "8"),
          prompt: "模仿动作",
          reference_video: resource("task_similar_transfer" as TaskId, "9"),
          schema_version: 2,
          selection: SELECTION,
        }),
      ],
    ] as const;

    for (const [rawTaskId, pipelineId, kind, input] of cases) {
      const projected = projectTaskCreationPreset(
        bundle(rawTaskId as TaskId, pipelineId, input),
      );
      expect(projected).toMatchObject({ kind, source_task_id: rawTaskId });
      if (kind === "assets") {
        expect(projected).toMatchObject({ draft: { concurrency: 4 } });
      }
    }
    expect(projectTaskCreationPreset(bundle(
      "20250102_030405_abcd" as TaskId,
      "legacy-history",
      { title: "legacy" },
    ))).toBeUndefined();
    expect(projectTaskCreationPreset(bundle(
      "task_invalid_similar" as TaskId,
      "standard",
      { mode: "fixed", output_path: "/unsafe" },
    ))).toBeUndefined();
    const cancelled = bundle(
      "task_cancelled_similar" as TaskId,
      "image-to-video",
      cases[2][3],
    );
    expect(projectTaskCreationPreset({
      ...cancelled,
      run: { ...cancelled.run, status: "cancelled" },
    })).toBeUndefined();
  });
});

it("keeps automatic history without a recipe and preserves exact explicit recipe parameters", () => {
 const automatic=createStandardInput({schema_version:2,mode:"fixed",text:"story",text_selection:SELECTION,speech:{mode:"direct",selection:SELECTION},visual:{mode:"none"}}, {defaultTemplate:TEMPLATE});
 const first=projectTaskCreationPreset(bundle("task_history_auto","standard",automatic),{});
 expect(first?.configuration).not.toHaveProperty("template");
 const { authoring: _implicit, ...saved } = automatic;
 expect(projectTaskCreationPreset(bundle("task_history_saved","standard",saved),{})?.draft)
   .toMatchObject({ visual_kind: "graphic", narration_enabled: true });
 const recipe={bundle:{...TEMPLATE,id:"onepix.1080x1920.video-default",digest:"f".repeat(64)},parameters:{title:"Exact caption title",text:"Exact text"}};
 const explicit=createStandardInput({...automatic,template_params:{},authoring:{...automatic.authoring!,recipe}}, {defaultTemplate:TEMPLATE});
 const second=projectTaskCreationPreset(bundle("task_history_recipe","standard",explicit),{});
 expect(second?.configuration).toMatchObject({template:recipe.bundle,template_params:recipe.parameters});
});
