import { assetPreparationPlanSchema, creationArtifactRevisionRefSchema, artifactRefSchema, productionRevisionRefSchema, outputSpecSchema, creationVisualRequirementSchema, styleComponentTypes, type CreationDocumentV2, type StyleComponentType } from "@onepix/domain";
import {assertAssetPreparationRecipe,assertCreationNativeContinuityFactsForPlanning,creationNativeContinuityFacts,creationNativeContinuityFactsSchema,canonicalCreationValue,creationShotVisualIntent,inheritPipelineVisualIntent,type AssetPreparationPipelineInputV1,type PipelineAuthoring,type ShortDramaPipelineInputV2,type StandardInputV2} from "@onepix/application";
import type { AgentCapabilityCatalogV1 } from "@onepix/agent-contracts";
import {sha256Utf8} from "@onepix/retrieval";
import { z } from "zod";
import { assertStandardContinuityVideoCapabilities, requiredCreationVisualInputs, requiredVisualInputsSchema, StandardContinuityVideoCapabilityError } from "./standard-continuity-capabilities.js";

const nativeStyleSlotsSchema = z.array(z.enum(styleComponentTypes)).max(styleComponentTypes.length);
const nativeStyleSchema = z.object({ asset_view_slots: nativeStyleSlotsSchema, production_slots: nativeStyleSlotsSchema }).strict();
const creationWorkSchema = z.object({
  schema_version: z.literal(1), id: z.string().min(1).max(128), revision: z.number().int().safe().nonnegative(),
  digest: productionRevisionRefSchema.shape.digest.optional(),
  output: outputSpecSchema,
  required_pipeline:z.literal("short-drama").optional(),
  native_continuity:creationNativeContinuityFactsSchema.optional(),
  native_style: nativeStyleSchema.optional(),
  asset_conditioning_references: z.array(artifactRefSchema.refine(ref => ref.kind === "image")).max(128).optional(),
  shots: z.array(z.object({
    id: z.string().min(1).max(128), duration_frames: z.number().int().safe().positive(),
    locked: z.object({ visual: z.boolean(), duration: z.boolean(), caption: z.boolean() }).strict(),
    locked_source: z.object({
      original: creationArtifactRevisionRefSchema, artifact: artifactRefSchema,
    }).strict().optional(),
    continuity_locked: z.boolean().default(false),
    continuity_generation_required: z.boolean().default(false),
    required_visual_inputs: requiredVisualInputsSchema.optional(),
    first_frame_available: z.literal(true).optional(),
    visual_intent:z.string().min(1).max(20000).optional(),visual_requirement:creationVisualRequirementSchema.optional(),
  }).strict()).max(64),
}).strict().refine(value => new Set(value.shots.map(shot => shot.id)).size === value.shots.length);
type CreationPlanningWorkSnapshot = z.output<typeof creationWorkSchema> & { readonly digest: string };

const nativeAssetWorkSchema = z.object({
  schema_version: z.literal(1), work_kind: z.literal("asset_preparation"), preparation: assetPreparationPlanSchema,
}).strict();

/** Reuse committed native authoring only after the exact host work reference is bound. */
export function normalizeCreationPlanningAssetPreparation(raw:unknown,reference:unknown,input:AssetPreparationPipelineInputV1):AssetPreparationPipelineInputV1 {
  assertCreationPlanningWorkReference(reference,"asset-preparation",input.work);
  const work=nativeAssetWorkSchema.parse(raw);
  return {...input,plan:work.preparation};
}

/** Persisted or direct candidates must not bypass deterministic native plan reuse. */
export function assertCreationPlanningAssetPreparation(raw:unknown,reference:unknown,input:AssetPreparationPipelineInputV1):void {
  const normalized=normalizeCreationPlanningAssetPreparation(raw,reference,input);
  if(canonicalCreationValue(normalized.plan)!==canonicalCreationValue(input.plan))throw Error("Planning must preserve the original work reference");
}

function creationNativeStyleSlots(document: Extract<CreationDocumentV2, { work_kind: "video" }>) {
  const selection = document.style_selection;
  const styleTargets = new Set(document.resource_bindings.filter(binding => binding.ref.kind === "style").map(binding => binding.target_shot_id));
  const hasTaskStyle = styleTargets.has(undefined);
  const boundShots = new Set(document.shots.filter(shot => hasTaskStyle || styleTargets.has(shot.id)).map(shot => shot.id));
  const shotStyleSelections = selection?.shots?.filter(shot => boundShots.has(shot.shot_id));
  const taskSlots = styleComponentTypes.filter(slot => selection?.components?.[slot] !== undefined);
  const assetViewSlots = hasTaskStyle ? taskSlots : [];
  const productionSlots = styleComponentTypes.filter(slot =>
    ((hasTaskStyle || boundShots.size > 0) && taskSlots.includes(slot)) || shotStyleSelections?.some(shot => shot.components[slot] !== undefined),
  );
  return productionSlots.length ? { asset_view_slots: assetViewSlots, production_slots: productionSlots } : undefined;
}

/** Exact work clocks, native requirements and source references from the authenticated current work. */
export async function creationPlanningWorkSnapshot(document: CreationDocumentV2, workDigest?:string):Promise<CreationPlanningWorkSnapshot|undefined> {
  if (document.work_kind !== "video") return undefined;
  const nativeStyle = creationNativeStyleSlots(document);
  const parsed=creationWorkSchema.parse({ schema_version: 1, id: document.id, revision: document.revision,
    ...(document.continuity?.requirements?.some(value=>value.preparation)?{required_pipeline:"short-drama"}:{}),
    ...(nativeStyle ? { native_style: nativeStyle } : {}),
    output: document.brief.output, shots: document.shots.map(shot => {
      const {id, duration_frames, locked, continuity, visual_requirement, selected_visual} = shot;
      const visual_intent = creationShotVisualIntent(shot);
      const requirements = document.continuity?.requirements?.filter(value => value.shot_ids.includes(id)) ?? [];
      const requiredVisual = requiredCreationVisualInputs(document, shot);
      const selected = locked.visual && selected_visual
        ? document.artifacts.find(value => value.id === selected_visual.id && value.revision === selected_visual.revision) : undefined;
      const clip = selected && document.timeline.clips.find(value => value.shot_id === id);
      const locked_source = selected && (selected.kind === "video" || selected.kind === "image") && !selected.placeholder &&
        clip?.artifact.id === selected.id && clip.artifact.revision === selected.revision &&
        selected.kind === selected.content.kind && selected.digest === selected.content.digest
        ? {original:{id:selected.id,revision:selected.revision},artifact:selected.content} : undefined;
      return {
        id, duration_frames, locked, ...(locked_source ? {locked_source} : {}),
        ...(visual_intent ? {visual_intent} : {}), ...(visual_requirement ? {visual_requirement} : {}),
        continuity_locked: Boolean(requirements.length || requiredVisual || continuity?.voice_pin_id && document.continuity?.voice_pins.some(pin => pin.locked && pin.id === continuity.voice_pin_id)),
        continuity_generation_required: requiredVisual !== undefined && !locked.visual,
        ...(requiredVisual ? { required_visual_inputs: requiredVisual.required } : {}),
        ...(requiredVisual?.required.last_frame && requiredVisual.hasFirstFrame ? { first_frame_available: true } : {}),
      };
    }),
  });
  const {required_pipeline,...work}=parsed,snapshot={...work,shots:parsed.shots.map(({visual_intent,visual_requirement,...shot})=>({...shot,...(visual_intent?{visual_intent}:{}),...(visual_requirement?{visual_requirement}:{})}))};
  const digest=await sha256Utf8(canonicalCreationValue(document));
  if(workDigest!==undefined&&productionRevisionRefSchema.shape.digest.parse(workDigest)!==digest)throw Error("Planning must preserve the original work reference");
  const sealed={...snapshot,digest,...(required_pipeline?{native_continuity:creationNativeContinuityFacts(document)}:{})};
  return required_pipeline?{...sealed,required_pipeline}:sealed;
}

export function assertCreationPlanningWorkStandardContinuity(raw: unknown, standard: StandardInputV2, catalog: AgentCapabilityCatalogV1): void {
  const work = creationWorkSchema.parse(raw);
  for (const [index, shot] of work.shots.entries()) {
    if (shot.required_visual_inputs) {
      assertStandardContinuityVideoCapabilities(standard, catalog, shot.id, {
        required: shot.required_visual_inputs, hasFirstFrame: shot.first_frame_available === true,
      }, index + 1);
    } else if (shot.continuity_generation_required && standard.authoring?.shots?.find(row => row.id === shot.id)?.visual_kind === "video") {
      // An older approval snapshot did not retain the roles. Replan from the original work.
      throw new StandardContinuityVideoCapabilityError("visual_roles_not_retained", shot.id, undefined, index + 1);
    }
  }
}

type NativeWorkClock = Pick<ShortDramaPipelineInputV2,"output"|"work"> & {
  readonly shots: readonly Pick<ShortDramaPipelineInputV2["shots"][number],"shot_id"|"duration_policy"|"duration_frames">[];
};

export function assertCreationPlanningWorkPipeline(raw:unknown,pipelineId:string,native?:NativeWorkClock,nativeWork?:{readonly id:string;readonly revision:number;readonly digest:string}):void{
  const work=creationWorkSchema.parse(raw);
  if(work.digest&&(pipelineId==="asset-preparation"||pipelineId==="series-production"))assertCreationPlanningWorkReference({id:work.id,revision:work.revision,digest:work.digest},pipelineId,nativeWork);
  if(work.required_pipeline&&pipelineId!==work.required_pipeline)throw Error("Planning must use short-drama to realize required continuity preparation");
  if(pipelineId!=="short-drama")return;
  if(!native||native.shots.length!==work.shots.length||work.shots.some((shot,index)=>native.shots[index]?.shot_id!==shot.id))throw Error("Planning must preserve original continuity shot identities in the native recipe");
  const reference=nativeWorkReference(work,native.work);
  if(native.work.digest!==reference.digest)throw Error("Planning must preserve the original work identity in the native recipe");
  const planned=native.output,original=work.output;
  if(planned.width!==original.width||planned.height!==original.height||planned.duration_frames!==original.duration_frames||planned.duration_tolerance_frames!==original.duration_tolerance_frames||
      BigInt(planned.fps.numerator)*BigInt(original.fps.denominator)!==BigInt(original.fps.numerator)*BigInt(planned.fps.denominator)){
    throw Error("Planning must preserve the original work output in the native recipe");
  }
  if(work.shots.some((shot,index)=>shot.locked.duration&&(native.shots[index]?.duration_policy!=="locked"||native.shots[index]?.duration_frames!==shot.duration_frames))){
    throw Error("Planning must preserve the original locked shot frame clock");
  }
}

function nativeWorkReference(work:z.infer<typeof creationWorkSchema>,candidate:ShortDramaPipelineInputV2["work"]){
  if(!work.digest)throw Error("Planning native work requires an authenticated original work digest");
  if(candidate.id!==work.id||candidate.revision!==work.revision)throw Error("Planning must preserve the original work identity in the native recipe");
  return{id:work.id,revision:work.revision,digest:work.digest};
}

/** A named component or an explicit disable belongs to the frozen style selection. */
function omitFrozenStyleSlots(style: NonNullable<ShortDramaPipelineInputV2["style"]>, slots: readonly StyleComponentType[]) {
  const authoring = { ...style };
  for (const slot of slots) delete authoring[slot];
  return authoring;
}

function normalizeNativeStyleFields(input: ShortDramaPipelineInputV2, frozen: z.infer<typeof nativeStyleSchema> | undefined): ShortDramaPipelineInputV2 {
  if (!frozen) return input;
  return {
    ...input,
    ...(input.style ? { style: omitFrozenStyleSlots(input.style, frozen.production_slots) } : {}),
    ...(input.asset_preparation.style && frozen.asset_view_slots.length ? {
      asset_preparation: { ...input.asset_preparation, style: omitFrozenStyleSlots(input.asset_preparation.style, frozen.asset_view_slots) },
    } : {}),
  };
}

/** Interactive and direct drafts use the same selected-component authority as formal planning. */
export function normalizeCreationNativeStyleAuthoring(document: CreationDocumentV2, input: ShortDramaPipelineInputV2): ShortDramaPipelineInputV2 {
  return document.work_kind === "video" ? normalizeNativeStyleFields(input, creationNativeStyleSlots(document)) : input;
}

export function assertCreationPlanningWorkNativeStyle(raw: unknown, input: ShortDramaPipelineInputV2): void {
  const { native_style: frozen } = creationWorkSchema.parse(raw);
  if (!frozen) return;
  const styles = [
    { style: input.style, path: ["style"], slots: frozen.production_slots },
    { style: input.asset_preparation.style, path: ["asset_preparation", "style"], slots: frozen.asset_view_slots },
  ];
  const issues = styles.flatMap(({ style, path, slots }) => slots.filter(slot => style?.[slot] !== undefined).map(slot => ({
    code: "custom" as const,
    path: ["execution_request", "input", ...path, slot],
    message: "Omit the inline component to preserve the frozen style selection",
  })));
  if (issues.length) throw new z.ZodError(issues);
}

export function normalizeCreationPlanningWorkNativeReference(raw: unknown, input: ShortDramaPipelineInputV2): ShortDramaPipelineInputV2 {
  const work = creationWorkSchema.parse(raw);
  const workReference = nativeWorkReference(work, input.work);
  const facts = work.native_continuity;
  if (!facts && !work.native_style) return { ...input, work: workReference };

  const normalized = normalizeNativeStyleFields(structuredClone(input), work.native_style);
  normalized.work = workReference;
  if (!facts) return normalized;
  const assets = normalized.asset_preparation.plan.assets;
  const verified = new Set(work.asset_conditioning_references?.map(canonicalCreationValue));
  const same = (left: unknown, right: unknown) => canonicalCreationValue(left) === canonicalCreationValue(right);
  const bound = new Map<string, typeof assets[number]>();
  for (const reference of facts.visuals) {
    if (reference.pin_kind !== "character" || reference.role !== "reference_image" ||
        !verified.has(canonicalCreationValue(reference.artifact))) continue;
    const character = normalized.characters.find(row => row.role_id === reference.pin_id);
    const shot = normalized.shots.find(row => row.shot_id === reference.shot_id);
    const view = shot?.views.find(row => row.instance_id === character?.instance_id);
    const instance = normalized.instances.find(row => row.instance_id === character?.instance_id);
    const asset = assets.find(row => row.definition.asset_id === instance?.asset_id);
    if (!view || view.view_id || !asset || asset.definition.category === "scene" || asset.sources.length) continue;
    const node = asset.nodes.find(row => row.angle === view.angle && same(row.custom_angle ?? null, view.custom_angle ?? null));
    if (node?.kind !== "generate" || node.depends_on.length || node.source_binding_id ||
        node.reference_artifact && !same(node.reference_artifact, reference.artifact)) continue;
    node.reference_artifact ??= reference.artifact;
    bound.set(JSON.stringify([reference.shot_id, reference.pin_id]), asset);
  }

  for (const [index, requirement] of facts.requirements.entries()) {
    const targets = new Set<typeof assets[number]>();
    for (const shotId of requirement.shot_ids) for (const visual of requirement.visual_inputs) {
      if (visual.role !== "reference_image") continue;
      const asset = bound.get(JSON.stringify([shotId, visual.pin_id]));
      if (asset) targets.add(asset);
    }
    if (!requirement.visual_inputs.length && (requirement.kind === "character" || requirement.kind === "appearance")) for (const subjectId of requirement.preparation?.subject_ids ?? []) {
      const characters = normalized.characters.filter(row => row.role_id === subjectId), character = characters.length === 1 ? characters[0] : undefined;
      if (!character || normalized.characters.filter(row => row.instance_id === character.instance_id).length !== 1) continue;
      const instances = normalized.instances.filter(row => row.instance_id === character.instance_id), instance = instances.length === 1 ? instances[0] : undefined;
      const matchingAssets = assets.filter(row => row.definition.asset_id === instance?.asset_id), asset = matchingAssets.length === 1 ? matchingAssets[0] : undefined;
      if (!instance || !asset || asset.definition.category === "scene") continue;
      if (requirement.shot_ids.every(id => {
        const shots = normalized.shots.filter(row => row.shot_id === id), shot = shots.length === 1 ? shots[0] : undefined;
        const views = shot?.views.filter(row => row.instance_id === instance.instance_id), view = views?.length === 1 ? views[0] : undefined;
        const nodes = asset.nodes.filter(node => node.angle === view?.angle && same(node.custom_angle ?? null, view?.custom_angle ?? null)), node = nodes.length === 1 ? nodes[0] : undefined;
        return shot?.visible_instance_ids.includes(instance.instance_id) && view && !view.view_id && asset.recipe.required_views.includes(view.angle) &&
          node?.kind === "generate" && (!node.reference_artifact || bound.get(JSON.stringify([id, subjectId])) === asset);
      })) targets.add(asset);
    }
    if (requirement.kind === "scene") for (const subjectId of requirement.preparation?.subject_ids ?? []) {
      const asset = assets.find(row => row.definition.asset_id === subjectId && row.definition.category === "scene");
      if (asset && requirement.shot_ids.every(id => {
        const shot = normalized.shots.find(row => row.shot_id === id);
        const scene = normalized.layouts.find(row => row.id === shot?.layout_id)?.scene;
        return scene?.asset_id === subjectId && !scene.view_id && asset.nodes.some(node => node.kind === "generate" && node.angle === scene.angle &&
          same(node.custom_angle ?? null, scene.custom_angle ?? null));
      })) targets.add(asset);
    }
    for (const asset of targets) {
      const invariants = asset.definition.invariants;
      const id = `onepix-continuity-${index}`;
      if (invariants.length < 64 && !invariants.some(row => row.id === id || row.locked && row.value.includes(requirement.invariants))) {
        invariants.push({ id, kind: "other", value: requirement.invariants, locked: true });
      }
    }
  }
  return normalized;
}

export function assertCreationPlanningWorkNativeContinuity(raw:unknown,input:ShortDramaPipelineInputV2):void{
  const work=creationWorkSchema.parse(raw);
  if(work.required_pipeline&&!work.native_continuity)throw Error("Planning native work requires authenticated continuity facts");
  const verified = new Set(work.asset_conditioning_references?.map(canonicalCreationValue));
  for (const asset of input.asset_preparation.plan.assets) {
    if (asset.sources.some(source => verified.has(canonicalCreationValue(source.source))) ||
        asset.nodes.some(node => node.reference_artifact && (!work.native_continuity || !verified.has(canonicalCreationValue(node.reference_artifact))))) {
      throw Error("creation_continuity_native:reference_missing");
    }
  }
  if(work.native_continuity)assertCreationNativeContinuityFactsForPlanning(work.native_continuity,input);
  for (const asset of input.asset_preparation.plan.assets) assertAssetPreparationRecipe(asset);
}

type PlanningShot = CreationPlanningWorkSnapshot["shots"][number];
type AuthoredShot = NonNullable<PipelineAuthoring["shots"]>[number];
type AuthoringPipeline = "standard" | "asset-based";

/** A frozen approved-source reference cannot be revalidated from a planning
 * snapshot that omitted the original locked artifact evidence. */
export class MissingPlanningLockedSourceEvidence extends Error {
  constructor() { super("Planning must preserve the original locked visual source"); }
}

function preserveLockedSource(shot: PlanningShot, planned: AuthoredShot, pipeline: AuthoringPipeline, normalize: boolean): AuthoredShot {
  if (!shot.locked.visual) return planned;
  const source = shot.locked_source;
  if (!normalize && pipeline === "standard" && !source && planned.source_work) throw new MissingPlanningLockedSourceEvidence();
  if (source && planned.visual_kind === source.artifact.kind && !planned.selection && !planned.animation && !planned.image_size && !planned.video_size) {
    if (planned.source_work) {
      if (pipeline === "standard" && canonicalCreationValue(planned.source_work) === canonicalCreationValue(source.original)) return planned;
    } else if (planned.source_artifact) {
      if (canonicalCreationValue(planned.source_artifact) === canonicalCreationValue(source.artifact)) {
        if (!normalize || pipeline !== "standard") return planned;
        const { source_artifact: _artifact, ...authoring } = planned;
        return { ...authoring, source_work: source.original };
      }
    } else if (planned.source) {
      if (planned.source.digest === source.artifact.digest) {
        if (!normalize || pipeline !== "standard") return planned;
        const { source: _resource, ...authoring } = planned;
        return { ...authoring, source_work: source.original };
      }
    } else if (normalize && pipeline === "standard") {
      return {...planned, source_work:source.original};
    }
  }
  throw Error("Planning must preserve the original locked visual source");
}

export function assertCreationPlanningWorkAuthoring(raw: unknown, authoring: PipelineAuthoring | undefined, pipeline: AuthoringPipeline = "standard"): void {
  const work = creationWorkSchema.parse(raw);
  for (const shot of work.shots.filter(shot => shot.continuity_locked || Object.values(shot.locked).some(Boolean))) {
    const planned = authoring?.shots?.find(value => value.id === shot.id);
    if (!planned) throw Error(shot.continuity_locked?"Planning must preserve original locked continuity shot identities":"Planning must preserve original locked stable shot identities");
    preserveLockedSource(shot, planned, pipeline, false);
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

export function normalizeCreationPlanningWorkAuthoring(raw: unknown, authoring: PipelineAuthoring | undefined, pipeline: AuthoringPipeline = "standard") {
  const work = creationWorkSchema.parse(raw);
  const normalized = inheritPipelineVisualIntent(authoring,work.shots);
  if (!normalized?.shots) return normalized;
  return {...normalized, shots:normalized.shots.map(planned => {
    const shot = work.shots.find(row => row.id === planned.id);
    return shot ? preserveLockedSource(shot,planned,pipeline,true) : planned;
  })};
}

/** Work identity is independent of the optional video-only shot projection. */
export function assertCreationPlanningWorkReference(raw:unknown,pipelineId:string,work?:{readonly id:string;readonly revision:number;readonly digest:string}){
 if(!["short-drama","asset-preparation","series-production"].includes(pipelineId))return;
 const reference=productionRevisionRefSchema.parse(raw);if(!work||reference.id!==work.id||reference.revision!==work.revision||reference.digest!==work.digest)throw Error("Planning must preserve the original work reference");
}
