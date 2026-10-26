import { outputSpecSchema, creationVisualRequirementSchema, type CreationDocumentV2 } from "@onepix/domain";
import {creationShotVisualIntent,inheritPipelineVisualIntent,type PipelineAuthoring} from "@onepix/application";
import { z } from "zod";

const creationWorkSchema = z.object({
  schema_version: z.literal(1), id: z.string().min(1).max(128), revision: z.number().int().safe().nonnegative(),
  output: outputSpecSchema,
  shots: z.array(z.object({
    id: z.string().min(1).max(128), duration_frames: z.number().int().safe().positive(),
    locked: z.object({ visual: z.boolean(), duration: z.boolean(), caption: z.boolean() }).strict(),
    continuity_locked: z.boolean().default(false),
    visual_intent:z.string().min(1).max(20000).optional(),visual_requirement:creationVisualRequirementSchema.optional(),
  }).strict()).max(64),
}).strict().refine(value => new Set(value.shots.map(shot => shot.id)).size === value.shots.length);

/** Finite authoring facts from the exact current work; source artifacts and prose stay with their owners. */
export function creationPlanningWorkSnapshot(document: CreationDocumentV2) {
  if (document.work_kind !== "video") return undefined;
  const parsed=creationWorkSchema.parse({ schema_version: 1, id: document.id, revision: document.revision,
    output: document.brief.output, shots: document.shots.map(shot => {const { id, duration_frames, locked, continuity,visual_requirement }=shot,visual_intent=creationShotVisualIntent(shot);return { id, duration_frames, locked,...(visual_intent?{visual_intent}:{}),...(visual_requirement?{visual_requirement}:{}),
      continuity_locked: Boolean(continuity?.visuals.some(association=>document.continuity?.visual_pins.some(pin=>pin.locked&&pin.id===association.pin_id))||continuity?.voice_pin_id&&document.continuity?.voice_pins.some(pin=>pin.locked&&pin.id===continuity.voice_pin_id)),
    };}),
  });
  return {...parsed,shots:parsed.shots.map(({visual_intent,visual_requirement,...shot})=>({...shot,...(visual_intent?{visual_intent}:{}),...(visual_requirement?{visual_requirement}:{})}))};
}

export function assertCreationPlanningWorkAuthoring(raw: unknown, authoring: PipelineAuthoring | undefined): void {
  const work = creationWorkSchema.parse(raw);
  for (const shot of work.shots.filter(shot => shot.continuity_locked || Object.values(shot.locked).some(Boolean))) {
    const planned = authoring?.shots?.find(value => value.id === shot.id);
    if (!planned) throw Error(shot.continuity_locked?"Planning must preserve original locked continuity shot identities":"Planning must preserve original locked stable shot identities");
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
