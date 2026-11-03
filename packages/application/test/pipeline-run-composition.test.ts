import { expect, it } from "vitest";
import * as application from "../src/index.js";

import { pipelineRunCompositionFixture as fixture } from "./pipeline-run-composition-fixture.js";

it("requires an explicit authentic standalone run binding without a fabricated creation session", () => {
  expect(application).toHaveProperty("pipelineRunCompositionRecordSchema");
  const schema = application.pipelineRunCompositionRecordSchema;
  const value = fixture();
  expect(schema.parse(value).run.origin).toEqual({ kind: "standalone" });
  expect(schema.safeParse({ ...value, run: { ...value.run, origin: undefined } }).success).toBe(false);
  expect(schema.safeParse({ ...value, task_session_id: "fabricated" }).success).toBe(false);
});
it("rejects cross-task, cross-project and different pipeline checkpoints before any effects", () => {
  const schema = application.pipelineRunCompositionRecordSchema;
  expect(schema).toBeDefined();
  const value = fixture();
  for (const changed of [
    { ...value, checkpoint: { ...value.checkpoint, task_id: "task_01k00000000000000000000001" } },
    { ...value, request: { ...value.request, pipeline_id: "asset-based" } },
    { ...value, checkpoint: { ...value.checkpoint, request_sha256: "b".repeat(64) } },
    { ...value, workspace: { ...value.workspace, output_policy: "project", project_id: `project_${"p".repeat(26)}` } },
    { ...value, checkpoint: { ...value.checkpoint, completed_stage: "initialize_storyboard" } },
  ]) expect(schema.safeParse(changed).success).toBe(false);
});

it("requires the immutable original creation admission for an owned run", () => {
  const value = fixture();
  const origin = { kind: "creation", operation_id: "generate_original", task_session_id: "task_session_original" };
  expect(application.pipelineRunCompositionRecordSchema.safeParse({ ...value, run: { ...value.run, origin } }).success).toBe(false);
});

it("accepts an explicit storyboard owner only at the exact preparation checkpoint and refuses final promotion", () => {
  const original = fixture();
  original.document.artifacts = original.document.artifacts.map(artifact => ({ ...artifact, placeholder: { schema_version: 1, kind: "storyboard", phase_id: "phase_original" } })) as typeof original.document.artifacts;
  const phase = { kind: "storyboard", phase_id: "phase_original", source_map: original.document.shots.map(shot => ({ shot_id: shot.id, source: shot.selected_visual, treatment: "labelled-placeholder" })) };
  const draft = { ...original, phase,
    checkpoint: { ...original.checkpoint, completed_stage: "initialize_storyboard", next_stage: "prepare_production" },
    variant: { id: "storyboard", revision: 0, purpose: "preview", policy_version: "production-phase-v1" },
  };
  const schema = application.pipelineRunCompositionRecordSchema;
  expect(schema.safeParse(draft).success).toBe(true);
  expect(schema.safeParse({ ...draft, checkpoint: original.checkpoint }).success).toBe(false);
  expect(schema.safeParse({ ...draft, variant: original.variant }).success).toBe(false);
  expect(schema.safeParse({ ...draft, phase: { ...phase, source_map: [] } }).success).toBe(false);
  expect(schema.safeParse({ ...draft, phase: { ...phase, source_map: [{ ...phase.source_map[0], shot_id: "foreign" }] } }).success).toBe(false);
  expect(schema.safeParse({ ...original, phase: { kind: "final" }, checkpoint: draft.checkpoint }).success).toBe(false);
});

it("never promotes a selected labelled storyboard placeholder through a final owner", () => {
 const value=fixture();
 value.document.artifacts[0]={...value.document.artifacts[0]!,placeholder:{schema_version:1,kind:"storyboard",phase_id:"phase_original"}} as typeof value.document.artifacts[number];
 expect(application.pipelineRunCompositionRecordSchema.safeParse(value).success).toBe(false);
 const draft={...value,phase:{kind:"storyboard",phase_id:"phase_original",source_map:value.document.shots.map(shot=>({shot_id:shot.id,source:shot.selected_visual,treatment:shot.id===value.document.shots[0]!.id?"labelled-placeholder":"selected-source"}))},checkpoint:{...value.checkpoint,completed_stage:"initialize_storyboard",next_stage:"prepare_production"},variant:{id:"storyboard",revision:0,purpose:"preview",policy_version:"production-phase-v1"}};
 expect(application.pipelineRunCompositionRecordSchema.safeParse(draft).success).toBe(true);
});

it("retains a real short-drama preparation identity at plan_storyboards rather than a Standard placeholder checkpoint",()=>{
 const original=fixture(),value={...original,run:{...original.run,pipeline_id:"short-drama"},request:{...original.request,pipeline_id:"short-drama"},checkpoint:{...original.checkpoint,pipeline_id:"short-drama",completed_stage:"plan_storyboards",next_stage:"prepare_production"},phase:{kind:"storyboard",phase_id:"phase_drama",source_map:original.document.shots.map(shot=>({shot_id:shot.id,source:shot.selected_visual,treatment:"selected-source"}))},variant:{id:"storyboard",revision:0,purpose:"preview",policy_version:"production-phase-v1"}};expect(application.pipelineRunCompositionRecordSchema.safeParse(value).success).toBe(true);expect(application.pipelineRunCompositionRecordSchema.safeParse({...value,checkpoint:{...value.checkpoint,completed_stage:"initialize_storyboard"}}).success).toBe(false);
});


it("retains native series-child admission identity and rejects an unbound child assertion", () => {
  const value = fixture();
  const origin = { kind: "creation", operation_id: "series_child_original", task_session_id: "task_session_original" };
  const creation = { ...origin, admission_digest: "a".repeat(64), identity_digest: "b".repeat(64), input_digest: "c".repeat(64), source_kind: "series_child" };
  const { kind: _kind, ...snapshot } = creation;
  const owned = { ...value, run: { ...value.run, origin }, snapshots: { ...value.snapshots, creation: snapshot } };
  expect(application.pipelineRunCompositionRecordSchema.safeParse(owned).success).toBe(true);
  expect(application.pipelineRunCompositionRecordSchema.safeParse({ ...owned, snapshots: { ...owned.snapshots, creation: { ...snapshot, operation_id: "foreign" } } }).success).toBe(false);
});

it("keeps project resource ownership when the run publishes into global space",()=>{
 const value=fixture(),project_id=`project_${"p".repeat(26)}`,workspace={...value.workspace,project_id},scope={kind:"project",project_id};
 const owned={...value,workspace,scope};
 expect(application.pipelineRunCompositionRecordSchema.parse(owned).workspace.output_policy).toBe("global");
 expect(application.pipelineRunCompositionRecordSchema.safeParse({...owned,scope:{kind:"global"}}).success).toBe(false);
 expect(application.pipelineRunCompositionRecordSchema.safeParse({...owned,scope:{kind:"project",project_id:`project_${"z".repeat(26)}`}}).success).toBe(false);
});
