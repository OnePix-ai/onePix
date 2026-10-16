import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { artifactRefSchema, resourceRefSchema } from "@onepix/domain";
import { buildResolvedStylePlan, compileStylePrompt } from "@onepix/application";
import { stylePlanInputFixture, stylePlanDigest } from "../../../../packages/application/test/style-plan-fixture.js";
import { recordPipelineStyleExecution } from "../../../../packages/node-engine/src/internal/utility/composition/style-execution.js";
import type { DesktopPipelineRunCompositionPortOptions } from "../../../../packages/node-engine/src/internal/utility/composition/full-pipeline-port.js";

function fixture() {
  const input = stylePlanInputFixture(), original_request = { pipeline_id: "standard", pipeline_version: "1.0.0", schema_version: 1, input: {} };
  input.request_digest = stylePlanDigest(original_request);
  const plan = buildResolvedStylePlan(input, stylePlanDigest), selection = { provider_id: "replicate", profile_id: "provider_profile_01k00000000000000000000005", model_id: "image-reviewed" };
  const bytes = Buffer.from("verified provider image bytes"), digest = createHash("sha256").update(bytes).digest("hex"), artifact = artifactRefSchema.parse({ schema_version: 1, id: `art_${"i".repeat(26)}`, task_id: input.task_id, kind: "image", digest });
  const record = { schema_version: 1, task_id: input.task_id, kind: "image", path: "frames/0/visual.png", sha256: digest, size: bytes.length, created_at: "2026-10-16T00:00:00Z" };
  const checkpoint = { task_id: input.task_id, original_request, request_sha256: input.request_digest, next_stage: "produce_assets", context: { resolved_style_plan: plan, storyboard: { frames: [{ image_prompt: "Two people in a cafe." }] }, input: { visual: selection }, provider_snapshot: { provider_snapshot_id: `provider_snapshot_${"d".repeat(64)}`, provider_snapshot_sha256: "d".repeat(64) } } };
  const reports: Record<string, unknown>[] = [];
  const options = { checkpoints: { load: async () => checkpoint }, tasks: { loadRun: async () => ({ task_id: input.task_id, status: "running" }) }, artifacts: { list: async () => [record], get: async () => bytes }, resources: { putJson: async (_task: string, value: Record<string, unknown>) => { reports.push(value); return resourceRefSchema.parse({ schema_version: 1, id: `res_${"r".repeat(26)}`, task_id: input.task_id, digest: stylePlanDigest(value) }); } } } as unknown as DesktopPipelineRunCompositionPortOptions;
  const request = { task_id: input.task_id, selection, prompt: compileStylePrompt("Two people in a cafe.", plan, "shot-1"), inputs: [], parameters: {}, correlation_id: `correlation_${"c".repeat(26)}`, width: 1080, height: 1920 };
  return { options, checkpoint, plan, request, reports, call: { task_id: input.task_id, shot_id: "shot-1", plan_digest: plan.digest, request_kind: "image" as const, request, artifact } };
}
it("records the verified returned publication and actual request separately from visual assessment", async () => {
  const h = fixture();
  await recordPipelineStyleExecution(h.options, h.call, new AbortController().signal);
  expect(h.reports[0]).toMatchObject({ kind: "style-execution", request_digest: stylePlanDigest(h.request), artifact: h.call.artifact, visual_assessment: "not-assessed" });
  expect(h.reports[0]?.effects).toEqual(expect.arrayContaining([expect.objectContaining({ path: "art.medium", execution: "applied", mechanism: "prompt-guidance", visual_assessment: "not-assessed" })]));
});
it.each(["prompt", "artifact", "plan", "snapshot"])("does not publish an applied report for changed %s evidence", async mode => {
  const h = fixture();
  if (mode === "prompt") h.request.prompt = "Style was dropped";
  if (mode === "artifact") h.call.artifact = artifactRefSchema.parse({ ...h.call.artifact, digest: "f".repeat(64) });
  if (mode === "plan") h.call.plan_digest = "f".repeat(64);
  if (mode === "snapshot") h.checkpoint.context.provider_snapshot.provider_snapshot_sha256 = "f".repeat(64);
  await expect(recordPipelineStyleExecution(h.options, h.call, new AbortController().signal)).rejects.toThrow();
  expect(h.reports).toEqual([]);
});

it("records animation guidance using the original asset strategy and narration fallback",async()=>{
 const h=fixture(),selection=h.request.selection;
 const original_request={...h.checkpoint.original_request,pipeline_id:"asset-based",input:{}};
 const bytes=Buffer.from("verified provider image bytes"),digest=createHash("sha256").update(bytes).digest("hex");
 const artifact=artifactRefSchema.parse({...h.call.artifact,kind:"video",digest});
 const raw=stylePlanInputFixture();raw.request_digest=stylePlanDigest(original_request);
 const plan=buildResolvedStylePlan({...raw,shots:[{id:"shot-1",kind:"video",existing:false,locked:false}]},stylePlanDigest);
 const checkpoint={...h.checkpoint,original_request,request_sha256:raw.request_digest,context:{...h.checkpoint.context,resolved_style_plan:plan,storyboard:null,scenes:[{narrations:["First.","Second."]}],input:{animation:{mode:"provider",selection},authoring:undefined}}};
 const options={...h.options,checkpoints:{load:async()=>checkpoint},artifacts:{list:async()=>[{schema_version:1,task_id:h.call.task_id,kind:"video",path:"frames/video.mp4",sha256:digest,size:bytes.length,created_at:"2026-10-16T00:00:00Z"}],get:async()=>bytes}} as unknown as DesktopPipelineRunCompositionPortOptions;
 await recordPipelineStyleExecution(options,{...h.call,artifact,plan_digest:plan.digest,request_kind:"video",request:{...h.request,prompt:compileStylePrompt("First. Second.",plan,"shot-1"),parameters:{duration_seconds:2}}},new AbortController().signal);
 expect(h.reports[0]).toMatchObject({artifact,visual_assessment:"not-assessed"});
});

it("reports local execution only from a verified composition and leaves visual quality unassessed",async()=>{
 const {localStyleExecutionReport}=await import("../../../../packages/node-engine/src/internal/utility/composition/style-local-effects.js");
 const {creationFixture}=await import("../../../../packages/application/test/creation-fixture.js"),{applyResolvedStylePlan}=await import("@onepix/application");
 const input=stylePlanInputFixture();const doc=creationFixture();doc.resource_bindings=[];
 const plan=buildResolvedStylePlan({...input,shots:doc.shots.map(shot=>({id:shot.id,kind:"image",existing:false,locked:false}))},stylePlanDigest),document=applyResolvedStylePlan(doc,plan);
 const h=fixture(),receipt=resourceRefSchema.parse({schema_version:1,id:`res_${"z".repeat(26)}`,task_id:input.task_id,digest:"e".repeat(64)});
 const result={binding:{document,task_id:input.task_id,scenes:doc.shots.map(shot=>({shot_id:shot.id,background:"#000000",media:{rect:{x:0,y:0,width:1080,height:1920},fit:"cover",position:"center",corner_radius_px:0},layers:[{kind:"media"}]}))},receipt_ref:receipt,video:{artifact:{...h.call.artifact,kind:"video"},evidence:{work:{id:doc.id,revision:doc.revision}}}};
 const report=localStyleExecutionReport(plan,document,result as unknown as Parameters<typeof localStyleExecutionReport>[2]);
 expect(report).toMatchObject({plan_digest:plan.digest,composition_receipt:receipt,visual_assessment:"not-assessed"});
 expect(report.shots[0]?.effects).toContainEqual(expect.objectContaining({path:"layout",execution:"applied",mechanism:"local-render"}));
 expect(report.shots[0]?.effects).toContainEqual(expect.objectContaining({path:"art.medium",execution:"pending"}));
 expect(()=>localStyleExecutionReport(plan,{...document,style_selection:{schema_version:1}},result as unknown as Parameters<typeof localStyleExecutionReport>[2])).toThrow();
});
