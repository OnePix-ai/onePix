import { productionRevisionRefSchema, outputSpecSchema, creationVisualRequirementSchema, type CreationDocumentV2 } from "@onepix/domain";
import {creationShotVisualIntent,inheritPipelineVisualIntent,type PipelineAuthoring} from "@onepix/application";
import { z } from "zod";

const creationWorkSchema = z.object({
  schema_version: z.literal(1), id: z.string().min(1).max(128), revision: z.number().int().safe().nonnegative(),
  digest:productionRevisionRefSchema.shape.digest.optional(),
  output: outputSpecSchema,
  required_pipeline:z.literal("short-drama").optional(),
  shots: z.array(z.object({
    id: z.string().min(1).max(128), duration_frames: z.number().int().safe().positive(),
    locked: z.object({ visual: z.boolean(), duration: z.boolean(), caption: z.boolean() }).strict(),
    continuity_locked: z.boolean().default(false),
    continuity_generation_required: z.boolean().default(false),
    visual_intent:z.string().min(1).max(20000).optional(),visual_requirement:creationVisualRequirementSchema.optional(),
  }).strict()).max(64),
}).strict().refine(value => new Set(value.shots.map(shot => shot.id)).size === value.shots.length);

/** Finite authoring facts from the exact current work; source artifacts and prose stay with their owners. */
export function creationPlanningWorkSnapshot(document: CreationDocumentV2,workDigest?:string) {
  if (document.work_kind !== "video") return undefined;
  const parsed=creationWorkSchema.parse({ schema_version: 1, id: document.id, revision: document.revision,...(workDigest?{digest:workDigest}:{}),
    ...(document.continuity?.requirements?.some(value=>value.preparation)?{required_pipeline:"short-drama"}:{}),
    output: document.brief.output, shots: document.shots.map(shot => {const { id, duration_frames, locked, continuity,visual_requirement }=shot,visual_intent=creationShotVisualIntent(shot),requirements=document.continuity?.requirements?.filter(value=>value.shot_ids.includes(id))??[],requiredVisual=Boolean(continuity?.visuals.some(association=>document.continuity?.visual_pins.some(pin=>pin.locked&&pin.id===association.pin_id))||requirements.some(value=>value.visual_inputs.length));return { id, duration_frames, locked,...(visual_intent?{visual_intent}:{}),...(visual_requirement?{visual_requirement}:{}),
      continuity_locked: Boolean(requirements.length||requiredVisual||continuity?.voice_pin_id&&document.continuity?.voice_pins.some(pin=>pin.locked&&pin.id===continuity.voice_pin_id)),
      continuity_generation_required:requiredVisual&&!locked.visual,
    };}),
  });
  const {required_pipeline,digest,...work}=parsed,base={...work,shots:parsed.shots.map(({visual_intent,visual_requirement,...shot})=>({...shot,...(visual_intent?{visual_intent}:{}),...(visual_requirement?{visual_requirement}:{})}))};
  const snapshot=digest?{...base,digest}:base;
  return required_pipeline?{...snapshot,required_pipeline}:snapshot;
}

export function assertCreationPlanningWorkPipeline(raw:unknown,pipelineId:string,nativeShots?:readonly {readonly shot_id:string}[],nativeWork?:{readonly id:string;readonly revision:number;readonly digest:string}):void{
  const work=creationWorkSchema.parse(raw);
  if(work.digest&&["short-drama","asset-preparation","series-production"].includes(pipelineId)&&(!nativeWork||nativeWork.id!==work.id||nativeWork.revision!==work.revision||nativeWork.digest!==work.digest))throw Error("Planning must preserve the original work reference");
  if(!work.required_pipeline)return;
  if(pipelineId!==work.required_pipeline)throw Error("Planning must use short-drama to realize required continuity preparation");
  if(nativeShots?.length!==work.shots.length||work.shots.some(shot=>!nativeShots?.some(row=>row.shot_id===shot.id)))throw Error("Planning must preserve original continuity shot identities in the native recipe");
}

export function assertCreationPlanningWorkAuthoring(raw: unknown, authoring: PipelineAuthoring | undefined): void {
  const work = creationWorkSchema.parse(raw);
  for (const shot of work.shots.filter(shot => shot.continuity_locked || Object.values(shot.locked).some(Boolean))) {
    const planned = authoring?.shots?.find(value => value.id === shot.id);
    if (!planned) throw Error(shot.continuity_locked?"Planning must preserve original locked continuity shot identities":"Planning must preserve original locked stable shot identities");
    if(shot.continuity_generation_required&&(planned.visual_kind==="graphic"||planned.source||planned.source_work||planned.source_artifact||planned.animation))throw Error("Planning must preserve conditioned generation for required continuity inputs");
    if (shot.locked.duration) {
      const fps = authoring?.output?.fps, original = work.output.fps;
      if (planned.duration_frames !== shot.duration_frames || !fps ||
          BigInt(fps.numerator) * BigInt(original.denominator) !== BigInt(original.numerator) * BigInt(fps.denominator)) {
        throw Error("Planning must preserve the original locked shot frame clock");
      }
    }
  }
}

export function normalizeCreationPlanningWorkAuthoring(raw:unknown,authoring:PipelineAuthoring|undefined){return inheritPipelineVisualIntent(authoring,creationWorkSchema.parse(raw).shots);}

/** Work identity is independent of the optional video-only shot projection. */
export function assertCreationPlanningWorkReference(raw:unknown,pipelineId:string,work?:{readonly id:string;readonly revision:number;readonly digest:string}){
 if(!["short-drama","asset-preparation","series-production"].includes(pipelineId))return;
 const reference=productionRevisionRefSchema.parse(raw);if(!work||reference.id!==work.id||reference.revision!==work.revision||reference.digest!==work.digest)throw Error("Planning must preserve the original work reference");
}
