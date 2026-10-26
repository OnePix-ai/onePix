import {validateLocalCompositionRepair,type CreationCompositionAdmission,type CompositionExecutionBinding,type LocalCompositionRepairV1} from "@onepix/application";
import type { VideoCreationDocumentV2 } from "@onepix/domain";
import { styleRenderBudgetSchema } from "@onepix/library-management";
import { compositionSceneSchema,mediaLimits } from "@onepix/media";
import {sameResourceRevision} from "@onepix/domain";
import {styleSceneManifestSchema} from "../media/style-scene-render-service.js";
import {assertLocalRepairBinding} from "./local-composition-repair.js";
import { compositionDigest } from "../media/creation-composition-authority.js";
import { creationSceneBudget, creationSceneText } from "../media/creation-scene-policy.js";

// Read-only evidence vocabulary. No caller can select this policy for new execution.
// These exact values were hashed by the original producing owner.
const historicalPolicy = Object.freeze({ id: "creation-style-v1", title: "first_visual_shot", layout: "automatic" });
const recipePolicy = Object.freeze({id:"creation-style-v2",title:"verified_recipe_or_first_visual_shot",caption:"current_work",layout:"verified_recipe_or_automatic"});
const explicitPolicy = Object.freeze({id:"creation-style-v3",title:"explicit_verified_recipe",caption:"current_work",layout:"verified_recipe_or_automatic"});
const same=(left:unknown,right:unknown)=>compositionDigest(left)===compositionDigest(right);
function historicalText(document: VideoCreationDocumentV2, shot: VideoCreationDocumentV2["shots"][number]) {
  const first = [...document.timeline.clips].sort((a, b) => a.start_frame - b.start_frame)[0];
  const title = (first?.shot_id === shot.id ? document.brief.title : "") || null;
  const caption = shot.caption || null;
  return { title, caption, roles: [...(title ? ["title" as const] : []), ...(caption ? ["caption" as const] : [])] };
}
function recipeText(document:VideoCreationDocumentV2,shot:VideoCreationDocumentV2["shots"][number]){
 const first=document.timeline.clips[0]?.shot_id,title=(shot.recipe?.title??(first===shot.id?document.brief.title:""))||null,caption=shot.caption||null;
 return{title,caption,roles:[...(title?["title" as const]:[]),...(caption?["caption" as const]:[])]};
}

/** All immutable manifests must name one exact producing policy for this admission. */
export function historicalScenePolicy(admission: CreationCompositionAdmission, budgetIds: readonly string[]) {
  const current = creationSceneBudget(admission);
  if (budgetIds.every(id => id === current.id)) return { budget: current, text: creationSceneText };
  const digest = compositionDigest(admission);
  const recipeId=`creation_style_${compositionDigest({admission:digest,policy:recipePolicy})}`;
  const text=budgetIds.every(id=>id===recipeId)?recipeText:historicalText;
  const policy=text===recipeText?recipePolicy:historicalPolicy;
  const planes = Math.max(1, admission.document.shots.reduce((count, shot) => count + text(admission.document, shot).roles.length, 0));
  const historical = styleRenderBudgetSchema.parse({
    schema_version: 1,
    id: `creation_style_${compositionDigest({ admission: digest, policy })}`,
    task_id: admission.task_id,
    scope: admission.scope,
    parent: { kind: "creation", id: admission.id, digest },
    policy_version: 1,
    created_at: admission.parent.run_created_at,
    max_attempts: planes,
    max_bytes: planes * mediaLimits.maxPngBytes,
    max_duration_ms: planes * mediaLimits.renderTimeoutMs,
  });
  if (!budgetIds.every(id => id === historical.id)) throw Error("Completed composition producing scene policy differs");
  return { budget: historical, text };
}

/** Called only by the committed publication reader, after the protected journal
 * proves both terminal stages. This selects an original compiler vocabulary;
 * it is never forwarded to fresh preparation, dispatch, or unknown recovery. */
export interface HistoricalCompositionParent {readonly record:LocalCompositionRepairV1;readonly binding:CompositionExecutionBinding;}
export function historicalCompositionTitlePolicy(binding:CompositionExecutionBinding,receipts:readonly unknown[],original?:HistoricalCompositionParent):{readonly historicalTitleFallback?:true}{
 if(original){
  const record=validateLocalCompositionRepair(original.record,compositionDigest),parent=original.binding;
  if(record.parent_binding_digest!==compositionDigest(parent)||record.original_owner_digest!==parent.owner_digest||record.original_owner_id!==parent.intent.owner.admission_id||!same(record.parent_intent,parent.intent)||record.task_id!==parent.task_id||record.document_digest!==parent.document_digest||record.parent_journal_digest!==compositionDigest({schema_version:1,binding:parent,attempts:{composition:record.parent_attempt}})||!same(record.output,{...parent.output,id:record.output.id})||!same(record.thumbnail,{...parent.thumbnail,output:{...parent.thumbnail.output,id:record.thumbnail.output.id}})||!same(record.budget,{...parent.budget,id:record.budget.id,parent:record.budget.parent,policy_version:record.policy_version}))throw Error("Original repair parent differs");
  const policy=historicalCompositionTitlePolicy(parent,receipts);
  assertLocalRepairBinding(record,parent,binding,policy);
  return policy;
 }
 if(receipts.length!==binding.scene_receipts.length)throw Error("Original scene receipt inventory differs");
 const manifests=receipts.map(value=>typeof value==="object"&&value!==null&&"budget_id"in value?styleSceneManifestSchema.parse(value):undefined);
 if(!manifests.some(Boolean))return{};
 if(receipts.length!==binding.scenes.length)throw Error("Original scene receipt inventory differs");
 const kind=binding.intent.owner.kind,digest=binding.owner_digest,id=binding.intent.owner.admission_id;
 const policies=kind==="pipeline-run"?[
  {id:`pipeline_style_${digest}`,historical:true},{id:`pipeline_style_v2_${digest}`,historical:false},
 ]:kind==="creation"?[historicalPolicy,recipePolicy,explicitPolicy].map(policy=>({id:`creation_style_${compositionDigest({admission:digest,policy})}`,historical:policy!==explicitPolicy})):[];
 const producing=policies.find(policy=>manifests.some(manifest=>manifest?.budget_id===policy.id));
 if(!producing||manifests.some(manifest=>manifest&&manifest.budget_id!==producing.id))throw Error("Original scene producing policy differs");
 const storyboard=binding.variant.id==="storyboard"&&binding.variant.purpose==="preview"&&binding.variant.policy_version==="production-phase-v1";
 const expectedMedia=kind==="pipeline-run"?storyboard?{id:`phase_media_${compositionDigest(id)}`,policy:"production-phase-v1"}:{id:`pipeline_media_${compositionDigest(id)}`,policy:"pipeline-composition-v1"}:{id:`creation_media_${digest}`,policy:"composition-v1:media-1"};
 if(binding.budget.id!==expectedMedia.id||binding.budget.policy_version!==expectedMedia.policy||binding.budget.parent.id!==id||binding.document_digest!==compositionDigest(binding.document))throw Error("Original scene owner differs");
 for(const [index,manifest]of manifests.entries()){
  const scene=compositionSceneSchema.parse(binding.scenes[index]);
  if(!manifest){
   const plain=kind==="pipeline-run"?{schema_version:1,owner_id:id,scene}:{schema_version:1,kind:"creation-unstyled-scene",policy_version:"composition-v1",admission_id:id,admission_digest:digest,scene};
   if(!same(receipts[index],plain)||scene.layers.some(layer=>layer.kind==="raster"&&layer.text))throw Error("Original unstyled scene differs");
   continue;
  }
  const shot=binding.document.shots.find(shot=>shot.id===scene.shot_id),selected=shot?.selected_visual;
  const source=binding.sources.find(value=>typeof value==="object"&&value!==null&&!Array.isArray(value)&&"original"in value&&same(value.original,selected&&{...selected,digest:binding.document.artifacts.find(artifact=>same({id:artifact.id,revision:artifact.revision},selected))?.digest}));
  const workDigest=kind==="pipeline-run"?binding.document_digest:binding.work_ref.digest;
  if(!shot||!source||typeof source!=="object"||Array.isArray(source)||!("artifact"in source)||!same(source.artifact,manifest.media_source)||!same(manifest.scene,scene)||!same(manifest.work,{id:binding.document.id,revision:binding.document.revision,digest:workDigest})||!same(manifest.output,{width:binding.document.brief.output.width,height:binding.document.brief.output.height})||!binding.styles.some(style=>sameResourceRevision(style,manifest.style))||!binding.document.resource_bindings.some(pin=>sameResourceRevision(pin.ref,manifest.style)&&(pin.target_shot_id===undefined||pin.target_shot_id===shot.id)))throw Error("Original scene manifest differs");
  const rasters=scene.layers.filter(layer=>layer.kind==="raster");
  if(manifest.planes.length!==rasters.length||rasters.some(plane=>!manifest.planes.some(proof=>proof.id===plane.id&&proof.record.task_id===binding.task_id&&proof.record.kind==="image"&&proof.record.sha256===plane.artifact.digest&&proof.host_receipt_ref.task_id===binding.task_id&&proof.request_ref.task_id===binding.task_id)))throw Error("Original scene raster proof differs");
 }
 return producing.historical?{historicalTitleFallback:true}:{};
}
