import {expect,it} from "vitest";
import {artifactRefSchema,videoCreationDocumentSchema} from "@onepix/domain";
import {creationFixture} from "../../packages/application/test/creation-fixture.js";
import {hasReviewedNewPreview,type PreviewReviewState} from "../support/live-stage-preview-review.js";

function fixture(){
 const previous=creationFixture(),document=structuredClone(previous);document.revision++;
 const artifact={id:"new_preview",revision:0,kind:"video" as const,digest:"b".repeat(64),dependencies:[],content:artifactRefSchema.parse({schema_version:1,task_id:"task_new_compose",id:`art_${"n".repeat(26)}`,kind:"video",digest:"b".repeat(64)})};document.artifacts.push(artifact);
 const current:PreviewReviewState={creation_document:videoCreationDocumentSchema.parse(document),creation:{creation_id:document.id,document_revision:document.revision,phase:"awaiting_review",current_stage:"final",pending_review:{id:"new_review",stage:"final",document_revision:document.revision,artifacts:{items:[{id:artifact.id,revision:artifact.revision}],offset:0,total_count:1}}}};
 return{previous,current};
}
it("waits for the actual review of the new immutable preview in the same current work",()=>{
 const f=fixture();expect(hasReviewedNewPreview(f.current,f.previous)).toBe(true);
});
it.each(["adopted_only","stale_review","foreign_work","stale_projection","old_artifact","wrong_stage","still_running"] as const)("does not confuse %s with a completed preview review",change=>{
 const f=fixture(),work=f.current.creation!,review=work.pending_review!;
 switch(change){
  case"adopted_only":delete work.pending_review;break;
  case"stale_review":review.document_revision=f.previous.revision;break;
  case"foreign_work":work.creation_id="foreign_work";break;
  case"stale_projection":work.document_revision=f.previous.revision;break;
  case"old_artifact":review.artifacts.items=[{id:f.previous.artifacts[2]!.id,revision:f.previous.artifacts[2]!.revision}];break;
  case"wrong_stage":review.stage="rough_cut";break;
  case"still_running":work.phase="working";break;
 }
 expect(hasReviewedNewPreview(f.current,f.previous)).toBe(false);
});
