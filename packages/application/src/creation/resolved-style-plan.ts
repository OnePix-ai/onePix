import { z } from "zod";
import { styleExecutionSummarySchema,artifactRefSchema, resourceRefSchema, creationVisualMotionSchema, videoCreationDocumentSchema, findStyleComponent, resolveStyleSelection, resourceRevisionRefSchema, resourceScopeSchema, sameResourceRevision, sha256Schema, styleSelectionSchema, styleSourceRevisionSchema, type StyleAssetBodyV2, type StyleSelection, type ResolvedStyleSlots, type VideoCreationDocumentV2 } from "@onepix/domain";
import { requireOwnerScope } from "../resources/owner-service.js";

export const styleEffectSchema = z.object({
  path: z.string().min(1).max(128), importance: z.enum(["required", "preferred"]),
  execution: z.enum(["pending", "applied", "unsupported", "not-applicable", "skipped"]),
  mechanism: z.enum(["local-render", "local-motion", "prompt-guidance", "reference-conditioning", "native-parameter"]).nullable(),
  reason: z.string().max(512), visual_assessment: z.enum(["not-assessed", "matches", "concern", "unavailable"]),
}).strict();
export const styleLocalEffectsReportSchema=z.object({schema_version:z.literal(1),kind:z.literal("style-local-execution"),root:resourceRevisionRefSchema.refine(ref=>ref.kind==="style"),task_id:z.string().min(1),plan_digest:sha256Schema,composition_receipt:resourceRefSchema,output:artifactRefSchema,
 shots:z.array(z.object({shot_id:z.string(),effects:z.array(styleEffectSchema).max(32)}).strict()).max(64),visual_assessment:z.literal("not-assessed")}).strict();
export type StyleLocalEffectsReport=z.infer<typeof styleLocalEffectsReportSchema>;
export function summarizeStyleExecution(raw:unknown){
 const report=styleLocalEffectsReportSchema.parse(raw),count=(path:string,mechanism:string)=>report.shots.filter(shot=>shot.effects.some(effect=>effect.execution==="applied"&&effect.mechanism===mechanism&&(path==="*"||effect.path===path))).length;
 const effects=report.shots.flatMap(shot=>shot.effects);
 return styleExecutionSummarySchema.parse({schema_version:1,root:report.root,layout_shots:count("layout","local-render"),prompt_guidance_shots:count("*","prompt-guidance"),local_motion_shots:count("camera.motion","local-motion"),transition_boundaries:count("camera.transition","local-render"),skipped_effects:effects.filter(effect=>["skipped","unsupported","not-applicable"].includes(effect.execution)).length,pending_effects:effects.filter(effect=>effect.execution==="pending").length,visual_assessment:"not-assessed"});
}
const shotInput = z.object({ id: z.string().min(1).max(128), kind: z.enum(["image", "video", "graphic"]), existing: z.boolean(), locked: z.boolean(), visual_motion: creationVisualMotionSchema.optional() }).strict();
const slot = z.object({ ref: resourceRevisionRefSchema.nullable(), origin: z.enum(["shot", "task", "preset", "project-default", "global-default", "neutral"]) }).strict();
const slots = z.object({ layout: slot, brand: slot, art: slot, camera: slot }).strict();
export const resolvedStylePlanSchema = z.object({
  schema_version: z.literal(1), compiler_version: z.literal("onepix-style-2"), mapping_version: z.literal("style-mechanisms-1"),
  task_id: z.string().min(1).max(128), request_digest: sha256Schema, scope: resourceScopeSchema,
  provider_snapshot: z.object({ provider_snapshot_id: z.string().regex(/^provider_snapshot_[a-f0-9]{64}$/u), provider_snapshot_sha256: sha256Schema }).strict().refine(value => value.provider_snapshot_id === `provider_snapshot_${value.provider_snapshot_sha256}`).optional(),
  root: resourceRevisionRefSchema, selection: styleSelectionSchema, sources: z.array(styleSourceRevisionSchema).min(1).max(64),
  task_slots: slots,
  shots: z.array(z.object({ shot_id: z.string().min(1).max(128), slots,
    transition:z.enum(["cut","crossfade"]).optional(), guidance: z.string().max(12000), effects: z.array(styleEffectSchema).max(24), visual_motion: creationVisualMotionSchema.optional(),
  }).strict()).max(64), digest: sha256Schema,
}).strict();
export type ResolvedStylePlanV1 = z.infer<typeof resolvedStylePlanSchema>;
const inputSchema = resolvedStylePlanSchema.pick({ task_id: true, request_digest: true, scope: true, root: true, selection: true, sources: true, provider_snapshot: true }).extend({ neutral: resourceRevisionRefSchema, shots: z.array(shotInput).max(64) }).strict();

export class StyleEffectUnavailable extends Error {
  readonly code = "INPUT_INVALID";
  readonly retryable = false;
  constructor(path: string, mechanisms: readonly string[]) { super(`Style required effect ${path} has no supported mechanism: ${mechanisms.join(", ")}`); this.name = "StyleEffectUnavailable"; }
}

/** Pure plan compilation after exact owner reads. No model selection, extra calls, or added budget. */
export function buildResolvedStylePlan(raw: z.input<typeof inputSchema>, digest: (value: unknown) => string): ResolvedStylePlanV1 {
  const input = inputSchema.parse(raw), sources = input.sources;
  const access = { actor: "system" as const, task_scope: input.scope, allow_global: true };
  for (const source of sources) {
    requireOwnerScope(access, source.metadata.ref.scope);
    const { digest: expected, ...ref } = source.metadata.ref;
    if (digest({ metadata: { ...source.metadata, ref }, body: source.body }) !== expected) throw Error("Style source differs from its exact content digest");
  }
  if (new Set(sources.map(source => digest(source.metadata.ref))).size !== sources.length || new Set(input.shots.map(shot => shot.id)).size !== input.shots.length) throw Error("Style plan sources and stable shots must be unique");
  if (input.selection.shots?.some(override => !input.shots.some(shot => shot.id === override.shot_id))) throw Error("Style override references an unknown stable shot");
  const root = sources.find(source => sameResourceRevision(source.metadata.ref, input.root));
  if (!root) throw Error("Style plan has no exact root source");
  if (root.body.schema_version === 1 && (Object.values(input.selection.components ?? {}).some(value => value !== undefined) || input.selection.shots?.length)) throw Error("Upgrade the preserved V1 source before composing new style components");
  const assets = sources.map(source => ({ ref: source.metadata.ref, body: source.body }));
  let selection = input.selection.preset===undefined&&root.body.schema_version===2&&root.body.style_type==="preset"?{...input.selection,preset:{...root.metadata.ref,kind:"style" as const}}:input.selection;
  if (root.body.schema_version === 2 && root.body.style_type !== "preset" && selection.preset && sameResourceRevision(selection.preset, root.metadata.ref)) {
    const { preset: _preset, ...rest } = selection;
    selection = { ...rest, components: { [root.body.style_type]: { ...root.metadata.ref, kind: "style" }, ...selection.components } };
  }
  const resolved = root.body.schema_version === 1 ? undefined : resolveStyleSelection({ selection, neutral: input.neutral, assets });
  const legacySlots = Object.fromEntries(["layout", "brand", "art", "camera"].map(name => [name, { ref: name === "layout" ? root.metadata.ref : null, origin: "preset" }])) as ResolvedStyleSlots;
  const shots = input.shots.map((shot,index) => {
    const slots = resolved?.shots.find(row => row.shot_id === shot.id)?.slots ?? resolved?.task ?? legacySlots;
    const effects: ResolvedStylePlanV1["shots"][number]["effects"] = [], guidance: string[] = [];
    let transition:"cut"|"crossfade"|undefined;
    let visualMotion: z.infer<typeof creationVisualMotionSchema> | undefined;
    const add = (path: string, policy: { importance: "required" | "preferred"; mechanisms: readonly string[] }, supported: "prompt-guidance" | "local-motion" | "local-render" | null, text: string, reason = "") => {
      const applicable = !shot.locked && !(shot.kind==="graphic"&&supported==="prompt-guidance") && (!shot.existing || supported === "local-motion"||supported==="local-render");
      const mechanism = applicable && supported && policy.mechanisms.includes(supported) ? supported : null;
      if (applicable && mechanism === null && policy.importance === "required") throw new StyleEffectUnavailable(path, policy.mechanisms);
      effects.push({ path, importance: policy.importance, execution: !applicable ? "not-applicable" : mechanism ? "pending" : "skipped", mechanism,
        reason: !applicable ? shot.locked ? "The original shot treatment is locked" : shot.kind==="graphic"?"Local graphics have no registered image-generation style mapping":"Existing media has no authorized redraw" : mechanism ? reason : reason || "No registered semantic mapping supports an accepted mechanism", visual_assessment: "not-assessed" });
      if (mechanism === "prompt-guidance" && text) guidance.push(text);
      return mechanism;
    };
    if (slots.art.ref) {
      const art = findStyleComponent(slots.art.ref, "art", assets).spec;
      for (const [field, value] of [["medium", art.medium === "unspecified" ? "" : art.medium], ["palette", art.palette], ["texture", art.texture], ["lighting", art.lighting], ["details", art.details]] as const) if (value) add(`art.${field}`, art.policy, "prompt-guidance", `${field}: ${value}`);
      for (const [index] of art.reference_images.entries()) add(`art.reference_images.${index}`, art.policy, null, "", "The selected adapters have no registered independent style-reference mapping");
      if (art.native_preset) add("art.native_preset", art.policy, null, "", "The semantic native preset is not registered for the selected adapter");
    }
    if (slots.brand.ref) {
      const brand = findStyleComponent(slots.brand.ref, "brand", assets).spec;
      if (brand.generation_palette) add("brand.generation_palette", { importance: "preferred", mechanisms: ["prompt-guidance"] }, "prompt-guidance", `color palette (preserve subject, clothing and product identity): ${Object.values(brand.colors).join(", ")}`);
    }
    if (slots.camera.ref) {
      const camera = findStyleComponent(slots.camera.ref, "camera", assets).spec;
      const applies = camera.applies_to.includes(shot.existing ? "existing" : shot.kind === "graphic" ? "image" : shot.kind);
      const cameraAdd = (path: string, value: string) => {
        if (!value || value === "unspecified") return;
        if (applies) add(path, camera.policy, "prompt-guidance", `${path.slice(7)}: ${value}`);
        else effects.push({ path, importance: camera.policy.importance, execution: "not-applicable", mechanism: null, reason: "Camera intent does not apply to this media kind", visual_assessment: "not-assessed" });
      };
      cameraAdd("camera.framing", camera.framing); cameraAdd("camera.angle", camera.angle); cameraAdd("camera.focal_intent", camera.focal_intent);
      if (camera.motion !== "unspecified" && applies) {
        const local = shot.kind === "image" && camera.policy.mechanisms.includes("local-motion") && !shot.visual_motion;
        const mechanism = add("camera.motion", camera.policy, local ? "local-motion" : "prompt-guidance", `camera movement: ${camera.motion}, strength ${camera.strength}`);
        if (mechanism === "local-motion") visualMotion = imageCameraMotion(camera);
      }
      cameraAdd("camera.pacing", camera.pacing);
      if(camera.transition!=="unspecified"){
        const next=input.shots[index+1];
        if(!next||!applies||shot.locked||next.locked)effects.push({path:"camera.transition",importance:camera.policy.importance,execution:"not-applicable",mechanism:null,reason:!next?"Last shot has no outgoing boundary":"Boundary or media applicability is protected",visual_assessment:"not-assessed"});
        else {
          const staticBoundary=(shot.kind==="image"||shot.kind==="graphic")&&(next.kind==="image"||next.kind==="graphic");
          if(add("camera.transition",camera.policy,camera.transition==="cut"||staticBoundary?"local-render":null,"","Only the existing clock and available still-image handles are used")==="local-render")transition=camera.transition;
        }
      }
    }
    return { shot_id: shot.id, slots,...(transition?{transition}:{}), guidance: guidance.length ? `Art and camera guidance (preserve the specified subjects, action and scene):\n${guidance.join("\n")}` : "", effects, ...(visualMotion ? { visual_motion: visualMotion } : {}) };
  });
  const body = { schema_version: 1, compiler_version: "onepix-style-2", mapping_version: "style-mechanisms-1", task_id: input.task_id, request_digest: input.request_digest, scope: input.scope, root: input.root, selection, sources, task_slots: resolved?.task ?? legacySlots, shots, ...(input.provider_snapshot ? {provider_snapshot:input.provider_snapshot}:{}) };
  return freeze(resolvedStylePlanSchema.parse({ ...body, digest: digest(body) }));
}

function imageCameraMotion(camera: Extract<StyleAssetBodyV2, { style_type: "camera" }>["spec"]): z.infer<typeof creationVisualMotionSchema> {
  if (camera.motion === "still" || camera.strength === 0) return { kind: "still" };
  const zoom = 1 + camera.strength * 0.15;
  const center = { zoom: camera.motion === "pull-out" ? zoom : 1, center_x: 0.5, center_y: 0.5 };
  return creationVisualMotionSchema.parse({ kind: "image_pan_zoom", interpolation: "linear", from: center, to: { zoom: camera.motion === "pull-out" ? 1 : zoom, center_x: camera.motion === "pan" || camera.motion === "tracking" ? 0.5 + camera.strength * 0.04 : 0.5, center_y: camera.motion === "tilt" ? 0.5 + camera.strength * 0.04 : 0.5 } });
}
/** Required guidance is appended after lexical clipping of the content prompt; never silently truncated. */
export function compileStylePrompt(base: string, plan: ResolvedStylePlanV1 | undefined, shotId: string): string {
  const guidance = plan?.shots.find(shot => shot.shot_id === shotId)?.guidance;
  if (!guidance) return base;
  const marker = `\n\n[onePix style ${plan!.digest}]\n`;
  const prompt = base.includes(marker)&&base.endsWith(guidance) ? base : `${base}${marker}${guidance}`;
  if (prompt.length > 20_000 || new TextEncoder().encode(prompt).byteLength > 80_000) throw Error("Style guidance exceeds the model prompt capacity");
  return prompt;
}
export function stylePlanComponents(plan: ResolvedStylePlanV1, shotId: string): StyleSelection["components"] {
  if(plan.sources.find(source=>sameResourceRevision(source.metadata.ref,plan.root))?.body.schema_version===1)return;
  const shot = plan.shots.find(shot => shot.shot_id === shotId);
  if (!shot) throw Error("Style plan has no original stable shot");
  return Object.fromEntries(Object.entries(shot.slots).map(([slot, value]) => [slot, value.ref ? { ...value.ref, kind: "style" } : null]));
}
export function applyResolvedStylePlan(document: VideoCreationDocumentV2, plan: ResolvedStylePlanV1 | undefined): VideoCreationDocumentV2 {
  if (!plan) return document;
  const transitions=[...(document.timeline.transitions??[])];
  const clips=[...document.timeline.clips].sort((a,b)=>a.start_frame-b.start_frame);
  for(let index=0;index<clips.length-1;index++){
    const left=clips[index]!,right=clips[index+1]!,style=plan.shots.find(shot=>shot.shot_id===left.shot_id);
    if(!style?.transition||left.shot_id===right.shot_id||left.start_frame+left.duration_frames!==right.start_frame||document.shots.some(shot=>(shot.id===left.shot_id||shot.id===right.shot_id)&&shot.locked.visual)||transitions.some(value=>value.left_clip_id===left.id||value.right_clip_id===right.id))continue;
    const image=(ref:{id:string;revision:number})=>{const kind=document.artifacts.find(value=>value.id===ref.id&&value.revision===ref.revision)?.kind;return kind==="image";};
    if(style.transition==="crossfade"&&(!image(left.artifact)||!image(right.artifact)))throw Error("Style crossfade requires original still-image handles");
    const frames=Math.max(1,Math.min(Math.round(document.brief.output.fps.numerator/document.brief.output.fps.denominator*0.2),Math.floor(left.duration_frames/2),Math.floor(right.duration_frames/2)));
    const common={id:`style_transition_${index}`,left_clip_id:left.id,right_clip_id:right.id};
    transitions.push(style.transition==="cut"?{...common,kind:"cut",duration_frames:0}:{...common,kind:"crossfade",duration_frames:frames});
  }
  return videoCreationDocumentSchema.parse({ ...document,timeline:{...document.timeline,...(transitions.length?{transitions}:{})}, style_selection: pinnedStyleSelection(plan), resource_bindings: resolvedStyleResourceBindings(document.resource_bindings, plan) });
}
export function pinnedStyleSelection(plan: ResolvedStylePlanV1): StyleSelection {
  if(plan.sources.find(source=>sameResourceRevision(source.metadata.ref,plan.root))?.body.schema_version===1)return {schema_version:1,preset:{...plan.root,kind:"style"},...(plan.selection.title_font?{title_font:plan.selection.title_font}:{})};
  const pins = Object.fromEntries(Object.entries(plan.task_slots).map(([key, value]) => [key, value.ref ? { ...value.ref, kind: "style" } : null]));
  return styleSelectionSchema.parse({ ...plan.selection, components: pins, shots: plan.shots.map(shot => ({ shot_id: shot.shot_id, components: stylePlanComponents(plan, shot.shot_id) })) });
}
export function resolvedStyleResourceBindings(bindings: VideoCreationDocumentV2["resource_bindings"], plan: ResolvedStylePlanV1): VideoCreationDocumentV2["resource_bindings"] {
  const binding = bindings.find(value => value.ref.kind === "style" && value.target_shot_id === undefined);
  if (binding && !sameResourceRevision(binding.ref, plan.root)) throw Error("Style plan differs from the original rendering binding");
  const resolved = { ref: plan.root, dependencies: plan.sources.map(source => source.metadata.ref).filter(ref => !sameResourceRevision(ref, plan.root)) };
  return binding ? bindings.map(value => value === binding ? resolved : value) : [...bindings, resolved];
}
function freeze<T>(value: T): T { if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
