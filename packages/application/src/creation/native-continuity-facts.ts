import { z } from "zod";
import { artifactRefSchema, creationContinuityRequirementSchema, creationContinuitySchema, type CreationDocumentV2, type VideoCreationDocumentV2, type ArtifactRef, type ScreenplayV1 } from "@onepix/domain";
import { canonicalCreationValue } from "./canonical-value.js";
import { shortDramaPipelineInputSchema, validateShortDramaScreenplay, type ShortDramaPipelineInputV2 } from "./production-input.js";
import { resolveShotDialogue } from "./shot-dialogue.js";
import { mergeProductionInvariants } from "./production-style.js";

const id = z.string().min(1).max(128);
const visual = z.object({
  shot_id: id, pin_id: id, pin_kind: creationContinuitySchema.shape.visual_pins.element.shape.kind.optional(),
  role: z.enum(["reference_image", "first_frame", "last_frame"]), artifact: artifactRefSchema.refine(value => value.kind === "image"),
}).strict();
const voice = creationContinuitySchema.shape.voice_pins.element.omit({ reference_audio: true, locked: true }).extend({ shot_id: id, reference_audio: artifactRefSchema.refine(value => value.kind === "audio").optional() });
export const creationNativeContinuityFactsSchema = z.object({
  schema_version: z.literal(1), work: z.object({ id, revision: z.number().int().safe().nonnegative() }).strict(),
  shot_ids: z.array(id).max(128), requirements: z.array(creationContinuityRequirementSchema).max(64),
  visuals: z.array(visual).max(2048), voices: z.array(voice).max(128),
}).strict();
type Facts = z.infer<typeof creationNativeContinuityFactsSchema>;

/** Exact original requirements and consumed pin references; no new source or view authority. */
export function creationNativeContinuityFacts(document: VideoCreationDocumentV2): Facts;
export function creationNativeContinuityFacts(document: CreationDocumentV2): Facts | undefined;
export function creationNativeContinuityFacts(document: CreationDocumentV2): Facts | undefined {
  if (document.work_kind !== "video") return undefined;
  const visuals: Facts["visuals"] = [], voices: Facts["voices"] = [];
  for (const shot of document.shots) {
    for (const association of shot.continuity?.visuals ?? []) {
      const pin = document.continuity?.visual_pins.find(value => value.id === association.pin_id);
      const artifact = pin && document.artifacts.find(value => value.id === pin.artifact.id && value.revision === pin.artifact.revision);
      if (!pin || !artifact || artifact.kind !== "image" || artifact.placeholder) throw Error("creation_continuity_native:reference_missing");
      visuals.push({ shot_id: shot.id, pin_id: pin.id, pin_kind: pin.kind, role: association.role, artifact: artifact.content });
    }
    if (shot.continuity?.voice_pin_id) {
      const pin = document.continuity?.voice_pins.find(value => value.id === shot.continuity?.voice_pin_id);
      const audio = pin?.reference_audio && document.artifacts.find(value => value.id === pin.reference_audio!.id && value.revision === pin.reference_audio!.revision);
      if (!pin || pin.reference_audio && (!audio || audio.kind !== "audio")) throw Error("creation_continuity_native:voice_mismatch");
      const { reference_audio: _logical, locked: _locked, ...binding } = pin;
      voices.push({ ...binding, shot_id: shot.id, ...(audio?.kind === "audio" ? { reference_audio: audio.content } : {}) });
    }
  }
  return creationNativeContinuityFactsSchema.parse({ schema_version: 1, work: { id: document.id, revision: document.revision }, shot_ids: document.shots.map(shot => shot.id), requirements: document.continuity?.requirements ?? [], visuals, voices });
}

type Asset = ShortDramaPipelineInputV2["asset_preparation"]["plan"]["assets"][number];
const same = (left: unknown, right: unknown) => canonicalCreationValue(left) === canonicalCreationValue(right);
function usesReference(asset: Asset, angle: string, reference: ArtifactRef, characterConditioning = false): boolean {
  const seen = new Set<string>();
  const selectedSource = (node: Asset["nodes"][number] | undefined, angle: string) => {
    if (node?.source_binding_id) return asset.sources.find(value => value.id === node.source_binding_id);
    const candidates = asset.sources.filter(value => value.known_view === angle);
    return candidates.length === 1 ? candidates[0] : undefined;
  };
  const matches = (source: Asset["sources"][number] | undefined) => Boolean(source && asset.definition.source_binding_ids.includes(source.id) && same(source.source, reference));
  const visit = (node: Asset["nodes"][number]): boolean => {
    if (seen.has(node.id)) return false;
    seen.add(node.id);
    if (characterConditioning && node.kind === "generate" && node.reference_artifact && same(node.reference_artifact, reference)) return true;
    if (matches(selectedSource(node, node.angle))) return true;
    return node.kind === "generate" && node.depends_on.some(parent => {
      const selected = asset.nodes.find(value => value.id === parent);
      return selected ? visit(selected) : false;
    });
  };
  const node = asset.nodes.find(node => node.angle === angle);
  return node ? visit(node) : matches(selectedSource(undefined, angle));
}

/** Carries the ordinal from the admitted work without exposing proposed IDs or prose. */
export class NativeContinuityShotError extends Error {
  readonly shotNumber: number;

  constructor(reason: "reference_missing" | "subject_not_in_shot" | "voice_mismatch" | "voice_pin_ambiguous", shotNumber: number) {
    super(`creation_continuity_native:${reason}`);
    this.shotNumber = shotNumber;
  }
}

/** Shared structural checks never need to read an opaque retained screenplay reference. */
function checkedNativeContinuityStructure(rawFacts: Facts, raw: ShortDramaPipelineInputV2): { facts: Facts; input: ShortDramaPipelineInputV2 } | undefined {
  const facts = creationNativeContinuityFactsSchema.parse(rawFacts);
  if (!facts.requirements.length && !facts.visuals.length && !facts.voices.length) return;
  const parsed = shortDramaPipelineInputSchema.safeParse(raw);
  if (!parsed.success) throw Error("creation_continuity_native:recipe_invalid");
  const input = parsed.data, assets = input.asset_preparation.plan.assets;
  if (input.work.id !== facts.work.id || input.work.revision !== facts.work.revision) throw Error("creation_continuity_native:work_mismatch");
  if (input.shots.length !== facts.shot_ids.length || facts.shot_ids.some((id, index) => input.shots[index]?.shot_id !== id)) throw Error("creation_continuity_native:shot_identity_mismatch");
  const characterInstance = (reference: Facts["visuals"][number]) => reference.pin_kind === "character" && reference.role === "reference_image"
    ? input.characters.find(character => character.role_id === reference.pin_id)?.instance_id
    : undefined;
  for (const asset of assets) for (const node of asset.nodes) {
    if (node.reference_artifact && (asset.definition.category === "scene" || !facts.visuals.some(reference =>
      same(reference.artifact, node.reference_artifact) && input.instances.some(instance =>
        instance.instance_id === characterInstance(reference) && instance.asset_id === asset.definition.asset_id)))) {
      throw Error("creation_continuity_native:reference_missing");
    }
  }
  const retains = (asset: Asset | undefined, invariant: string) => {
    const locked = asset?.definition.invariants.filter(value => value.locked) ?? [];
    return locked.length ? locked.some(value => value.value.includes(invariant)) : asset && [asset.definition.description, asset.definition.name].some(value => value.trim().length > 0 && value === invariant);
  };
  for (const requirement of facts.requirements.filter(value => value.preparation)) for (const subjectId of requirement.preparation!.subject_ids) {
    const character = requirement.kind !== "scene" ? input.characters.find(row => row.role_id === subjectId) : undefined;
    const instance = character && input.instances.find(row => row.instance_id === character.instance_id);
    const scene = requirement.kind === "scene" || requirement.kind === "style" ? assets.find(row => row.definition.category === "scene" && row.definition.asset_id === subjectId) : undefined;
    if (!instance && !scene) throw Error("creation_continuity_native:subject_missing");
    const asset = instance ? assets.find(row => row.definition.asset_id === instance.asset_id) : scene;
    const retained = retains(asset, requirement.invariants);
    // Preparation style reaches generated views only; adopted pixels and subject identity retain their own proof.
    const globalStyle = !retained && requirement.kind === "style" && asset && mergeProductionInvariants(input.asset_preparation.style?.locked_invariants ?? [], asset.definition.invariants).some(value => value.locked && value.value.includes(requirement.invariants)) && requirement.shot_ids.every(shotId => {
      const shot = input.shots.find(row => row.shot_id === shotId), layout = input.layouts.find(row => row.id === shot?.layout_id);
      const views = instance ? shot?.views.filter(view => view.instance_id === instance.instance_id) ?? [] : layout ? [layout.scene] : [];
      return views.length > 0 && views.every(view => {
        const nodes = asset.nodes.filter(node => node.angle === view.angle && same(node.custom_angle ?? null, view.custom_angle ?? null));
        return !view.view_id && nodes.length > 0 && nodes.every(node => node.kind === "generate");
      });
    });
    if (!retained && !globalStyle) throw Error("creation_continuity_native:invariants_missing");
    for (const shotId of requirement.shot_ids) {
      const shot = input.shots.find(row => row.shot_id === shotId), layout = input.layouts.find(row => row.id === shot?.layout_id);
      const visible = instance && shot?.visible_instance_ids.includes(instance.instance_id) && shot.views.some(view => view.instance_id === instance.instance_id);
      if (!visible && !(scene && layout?.scene.asset_id === subjectId)) throw new NativeContinuityShotError("subject_not_in_shot", facts.shot_ids.indexOf(shotId) + 1);
    }
  }
  for (const reference of facts.visuals) {
    if (reference.role !== "reference_image") throw Error("creation_continuity_native:reference_role_unsupported");
    const shot = input.shots.find(row => row.shot_id === reference.shot_id)!, layout = input.layouts.find(row => row.id === shot.layout_id);
    const consumed = assets.filter(asset => shot.views.some(view => {
      const instance = input.instances.find(row => row.instance_id === view.instance_id);
      return instance?.asset_id === asset.definition.asset_id &&
        usesReference(asset, view.angle, reference.artifact, !view.view_id && view.instance_id === characterInstance(reference));
    }) || layout?.scene.asset_id === asset.definition.asset_id && usesReference(asset, layout.scene.angle, reference.artifact));
    if (!consumed.length) throw new NativeContinuityShotError("reference_missing", facts.shot_ids.indexOf(reference.shot_id) + 1);
    for (const requirement of facts.requirements.filter(value => value.shot_ids.includes(reference.shot_id) && value.visual_inputs.some(input => input.pin_id === reference.pin_id))) {
      if (!consumed.some(asset => retains(asset, requirement.invariants))) throw Error("creation_continuity_native:invariants_missing");
    }
  }
  return { facts, input };
}

/** Strict native dispatch requires the authenticated canonical screenplay for retained voice pins. */
export function assertCreationNativeContinuityFacts(rawFacts: Facts, raw: ShortDramaPipelineInputV2, canonicalScreenplay?: ScreenplayV1): void {
  const checked = checkedNativeContinuityStructure(rawFacts, raw);
  if (checked) assertNativeContinuityVoices(checked.facts, checked.input, canonicalScreenplay);
}

/** Planning/pre-admission may defer only the retained voice-to-role join to strict native dispatch. */
export function assertCreationNativeContinuityFactsForPlanning(rawFacts: Facts, raw: ShortDramaPipelineInputV2): void {
  const checked = checkedNativeContinuityStructure(rawFacts, raw);
  if (checked && checked.input.screenplay.kind === "inline") assertNativeContinuityVoices(checked.facts, checked.input);
}

function assertNativeContinuityVoices(facts: Facts, input: ShortDramaPipelineInputV2, canonicalScreenplay?: ScreenplayV1): void {
  if (facts.voices.length) {
    const screenplay = input.screenplay.kind === "inline" ? input.screenplay.value : canonicalScreenplay;
    if (!screenplay) throw Error("creation_continuity_native:screenplay_required");
    validateShortDramaScreenplay(input, screenplay);
    for (const original of facts.voices) {
      const shot = input.shots.find(row => row.shot_id === original.shot_id);
      const roles = new Set(shot ? resolveShotDialogue(shot, screenplay, input.characters, input.video.dialogue_route).map(row => row.utterance.role_id) : []);
      // A shot-level pin has no role selector. Never silently apply it only to the first cue.
      if (roles.size > 1) throw new NativeContinuityShotError("voice_pin_ambiguous", facts.shot_ids.indexOf(original.shot_id) + 1);
      const planned = input.characters.find(row => roles.has(row.role_id))?.voice;
      if (!planned || !same(original.selection, planned.selection) || original.voice_id !== planned.voice_id || original.speed !== planned.speed || !same(original.reference_audio, planned.reference_audio)) throw new NativeContinuityShotError("voice_mismatch", facts.shot_ids.indexOf(original.shot_id) + 1);
    }
  }
}
