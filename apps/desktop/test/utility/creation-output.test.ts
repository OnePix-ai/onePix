import { requireVideoCreationDocument } from "@onepix/domain";
import { expect, it } from "vitest";
import { artifactRefSchema, videoCreationDocumentSchema } from "@onepix/domain";
import * as output from "../../src/utility/task-session/creation-output.js";
it("imports the verified original video without inventing frame timing from rounded duration", () => {
  const document = videoCreationDocumentSchema.parse({
    schema_version: 2, work_kind: "video",
    id: "work",
    revision: 0,
    brief: {
      title: "Film",
      objective: "Film",
      language: "zh-CN",
      output: {
        schema_version: 1,
        width: 1080,
        height: 1920,
        fps: {
          numerator: 30,
          denominator: 1
        },
        duration_frames: 1,
        duration_tolerance_frames: 0
      }
    },
    shots: [],
    artifacts: [],
    timeline: {
      clips: []
    },
    audio_tracks: [],
    resource_bindings: []
  });
  const ref = artifactRefSchema.parse({
    schema_version: 1 as const,
    task_id: "task_original",
    id: `art_${"a".repeat(26)}`,
    kind: "video" as const,
    digest: "a".repeat(64)
  });
  const next = output.adoptCompletedVideo(document, ref, {
    format: {
      duration: 2,
      format_name: "mp4"
    },
    streams: [{
      codec_type: "video",
      codec_name: "h264",
      width: 1920,
      height: 1080,
      r_frame_rate: "30000/1001"
    }]
  });
  expect(next.revision).toBe(1);
  expect(next.artifacts[0]?.content).toEqual(ref);
  expect(requireVideoCreationDocument(next).brief.output).toMatchObject({
    width: 1920,
    height: 1080,
    fps: {
      numerator: 30000,
      denominator: 1001
    },
    duration_frames: document.brief.output.duration_frames
  });
  expect(requireVideoCreationDocument(next).timeline.clips).toEqual([]);
});
it("requires the original transcription task, pipeline, audio and model selection", () => {
  const task_id = "task_transcript";
  const audio = {
    schema_version: 1,
    task_id,
    id: `res_${"a".repeat(26)}`,
    digest: "b".repeat(64)
  };
  const selection = {
    profile_id: `provider_profile_${"a".repeat(26)}`,
    provider_id: "fixture",
    model_id: "fixture"
  };
  const input = {
    schema_version: 1,
    audio,
    selection,
    language_hints: []
  };
  const result = {
    schema_version: 1,
    task_id,
    pipeline: {
      id: "audio-transcription",
      version: "1.0.0"
    },
    audio,
    selection,
    transcript: "Original text"
  };
  expect(output.completedCreationTranscription(task_id, input, result)?.transcript).toBe("Original text");
  for (const invalid of [{
    ...result,
    task_id: "task_other"
  }, {
    ...result,
    pipeline: {
      id: "standard",
      version: "1.0.0"
    }
  }, {
    ...result,
    audio: {
      ...audio,
      digest: "c".repeat(64)
    }
  }, {
    ...result,
    selection: {
      ...selection,
      model_id: "other"
    }
  }]) expect(output.completedCreationTranscription(task_id, input, invalid)).toBeUndefined();
});

it("decodes standalone shape while preserving authored shots, timeline and independent audio on adoption",async()=>{
 const {creationFixture}=await import("../../../../packages/domain/test/creation-fixture.js");
 const document=creationFixture(),ref=artifactRefSchema.parse({schema_version:1,task_id:"task_final",id:`art_${"a".repeat(26)}`,kind:"video",digest:"a".repeat(64)});
 const probe={format:{duration:1,format_name:"mp4"},streams:[{codec_type:"video" as const,codec_name:"h264",width:160,height:90,r_frame_rate:"30/1"}]};
 const raw={schema_version:1,task_id:ref.task_id,pipeline:{id:"creation.compose",version:"1.0.0"},final_video:ref,thumbnail:{...ref,kind:"image",id:`art_${"t".repeat(26)}`},receipt_ref:{schema_version:1,task_id:ref.task_id,id:`res_${"r".repeat(26)}`,digest:"b".repeat(64)},work:{id:document.id,revision:document.revision,digest:"c".repeat(64)},variant:{id:"authored",revision:0,purpose:"export",policy_version:"composition-v1"},probe,evidence:{}};
 expect(output.completedCreationVideo("creation.compose",raw)).toEqual({ref,probe});
 expect(output.completedCreationVideo("creation.compose",{...raw,thumbnail:{...raw.thumbnail,task_id:"task_other"}})).toBeUndefined();
 const next=output.adoptCompletedVideo(document,ref,probe);
 expect(next.revision).toBe(document.revision+1);expect(requireVideoCreationDocument(next).shots).toEqual(document.shots);expect(requireVideoCreationDocument(next).timeline).toEqual(document.timeline);expect(requireVideoCreationDocument(next).audio_tracks).toEqual(document.audio_tracks);expect(next.brief).toEqual(document.brief);
 expect(next.artifacts.slice(0,document.artifacts.length)).toEqual(document.artifacts);
});
