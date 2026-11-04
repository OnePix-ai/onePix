import { canonicalCreationValue, compositionOriginSchema, compositionPreparedScenesSchema, compositionRequestSchema, type CreationCompositionService, type TaskStore } from "@onepix/application";
import { taskIdSchema } from "@onepix/domain";
import { creationCompositionInputSchema, creationCompositionOutputSchema, type CreationCompositionPipelinePort } from "@onepix/pipelines/creation-composition";
import type { CompositionSourceEvidence } from "@onepix/media";
import { compositionDigest } from "../media/creation-composition-authority.js";
import { CreationCompositionExecutionAuthority } from "../media/creation-composition-execution.js";
import { CompositionExecutionService, type CompositionExecutionServiceOptions } from "../media/composition-execution-service.js";
import type { DesktopCreationCompositionSources } from "../media/creation-composition-service.js";
import type { CreationStyleSceneOwner } from "../media/creation-style-scene-owner.js";
import type { StyleSceneRenderService } from "../media/style-scene-render-service.js";
import type { DesktopCreationTaskInitializer } from "../task-session/creation-task-initializer.js";
import type { DesktopCompositionPreparation } from "./preparation.js";

const same = (a: unknown, b: unknown) => canonicalCreationValue(a) === canonicalCreationValue(b);
type Request = Parameters<CreationCompositionPipelinePort["admit"]>[0];
export interface DesktopCreationCompositionPipelinePortOptions {
  readonly revision?:{prepare(admission:import("@onepix/agent-contracts").CreationAdmissionV2,signal:AbortSignal):Promise<void>};
  readonly preparation: DesktopCompositionPreparation;
  readonly initializer: DesktopCreationTaskInitializer;
  readonly tasks: Pick<TaskStore, "loadRun">;
  readonly composition: CreationCompositionService<CompositionSourceEvidence>;
  readonly owner: CreationStyleSceneOwner;
  readonly sources: DesktopCreationCompositionSources;
  /** Actual renderer service bound to this child, not a callback supplying claimed ready evidence. */
  readonly scene?: (childId: string) => StyleSceneRenderService;
  readonly execution: Omit<CompositionExecutionServiceOptions, "authority">;
  readonly clock: { now(): Date };
}

/** Standalone adapter: one original operation, private child and deterministic common execution. */
export class DesktopCreationCompositionPipelinePort implements CreationCompositionPipelinePort {
  readonly #options: DesktopCreationCompositionPipelinePortOptions;
  constructor(options: DesktopCreationCompositionPipelinePortOptions) { this.#options = { ...options }; }
  async #bind(raw: Request, signal: AbortSignal, existing: boolean) {
    signal.throwIfAborted();
    const task_id = taskIdSchema.parse(raw.task_id), input = creationCompositionInputSchema.parse(raw.input), options = this.#options;
    const stored = await options.preparation.get(input.intent.owner.admission_id), { preparation } = stored;
    if (!same(stored.input, input) || preparation.origin.task_id !== task_id) throw Error("composition_original_preparation_mismatch");
    const run = await options.tasks.loadRun(task_id);
    if (!run) throw Error("composition_original_run_missing");
    const original = await options.initializer.original(run);
    const parent = original.admission;
    const origin = compositionOriginSchema.parse({ schema_version: 1, kind: "creation.compose.origin", task_id: parent.task_id, task_session_id: parent.task_session_id, operation_id: parent.operation_id, scope: original.scope,
      work: { id: parent.document.id, revision: parent.document.revision, digest: compositionDigest(parent.document) }, pipeline: { id: "creation.compose", version: "1.0.0" }, intent: input.intent });
    if (!same(original.request.input, input) || !same(preparation.origin, origin) || compositionDigest(origin) !== input.expected_owner_digest) throw Error("composition_original_owner_mismatch");
    const request = compositionRequestSchema.parse({ schema_version: 1, id: preparation.id, parent_operation_id: parent.operation_id, expected_parent_digest: compositionDigest(parent), task_session_id: parent.task_session_id,
      work: { kind: "existing", revision: parent.document.revision }, variant: preparation.variant, styles: preparation.styles, origins: preparation.origins });
    if (existing && !await options.composition.store.get(preparation.id)) throw Error("composition_original_child_missing");
    const admission = await options.composition.admit(request, signal);
    await options.revision?.prepare(parent,signal);
    signal.throwIfAborted();
    return { original, preparation, admission, input };
  }
  async admit(request: Request, signal: AbortSignal): Promise<void> { await this.#bind(request, signal, false); }
  async #execution(request: Request, signal: AbortSignal, render: boolean) {
    const bound = await this.#bind(request, signal, true), options = this.#options, { admission, preparation } = bound;
    if (render) await options.composition.materialize(admission.id, signal);
    const prepared = await options.owner.resolve(admission.id, signal);
    if (!same(prepared.admission, admission)) throw Error("composition_scene_owner_mismatch");
    const styled = admission.document.shots.filter(shot => admission.styles.some(pin => pin.target_shot_id === undefined || pin.target_shot_id === shot.id));
    const scene = styled.length ? options.scene?.(admission.id) : undefined;
    if (styled.length && !scene) throw Error("composition_original_scene_service_missing");
    let saved = await options.preparation.store.getScenes(admission.id);
    if (!saved) {
      if (!render) throw Error("composition_original_scene_index_missing");
      await scene?.preflight(styled.map(shot=>({budget_id:prepared.budget.id,shot_id:shot.id})),admission.document,signal);
      await options.owner.ensure(admission.id,signal);
      const manifests = [];
      for (const shot of styled) {
        const result = await scene!.reconcile({ budget_id: prepared.budget.id, shot_id: shot.id }, signal);
        if (result.status === "pending") return { status: "pending" as const, stage: "composition" as const, reason: result.reason === "renderer_outcome_unknown" ? "unknown" as const : "publication" as const };
        manifests.push({ shot_id: shot.id, ref: result.manifest_ref });
      }
      await this.#bind(request, signal, true);
      saved = await options.preparation.store.saveScenes({ schema_version: 1, id: admission.id, preparation_digest: compositionDigest(preparation), admission_digest: compositionDigest(admission), manifests });
    }
    const index = compositionPreparedScenesSchema.parse(saved);
    if (index.id !== admission.id || index.preparation_digest !== compositionDigest(preparation) || index.admission_digest !== compositionDigest(admission) || !same(index.manifests.map(value => value.shot_id).sort(), styled.map(shot => shot.id).sort())) throw Error("composition_original_scene_index_mismatch");
    // The index locates original receipts only. The actual authority verifies every scene host receipt.
    const authority = new CreationCompositionExecutionAuthority({ owner: options.owner, sources: options.sources, resources: options.execution.resources, artifacts: options.execution.artifacts, ...(scene ? { scene } : {}), scene_manifests: index.manifests });
    const common = new CompositionExecutionService({ ...options.execution, authority: { resolve: async (intent, active) => {
      const current = await this.#bind(request, active, true);
      if (!same(intent, current.input.intent) || !same(current.admission, admission)) throw Error("composition_original_execution_mismatch");
      return authority.resolve(intent, active);
    }, verifyDerivative: async (binding, active) => {
      const current = await this.#bind(request, active, true);
      const { id, revision, purpose, policy_version } = current.admission.variant;
      if (!same(current.admission, admission) || !same(binding.intent, current.input.intent) ||
          binding.owner_digest !== compositionDigest(current.admission) || binding.task_id !== current.admission.task_id ||
          !same(binding.scope, current.admission.scope) || !same(binding.document, current.admission.document) ||
          binding.document_digest !== current.admission.document_digest ||
          !same(binding.variant, { id, revision, purpose, policy_version })) {
        throw Error("composition_original_derivative_authority_mismatch");
      }
    } } });
    return { status: "ready" as const, common, bound };
  }
  async reconcile(request: Request, signal: AbortSignal) {
    const execution = await this.#execution(request, signal, true);
    if (execution.status === "pending") return execution;
    const result = await execution.common.reconcile(execution.bound.input.intent, signal);
    if (result.status === "pending") return { status: "pending" as const, stage: result.stage, reason: result.reason };
    const verified = await execution.common.verify(execution.bound.input.intent, result.receipt_ref, signal);
    await this.#bind(request, signal, true);
    return { status: "ready" as const, receipt_ref: verified.receipt_ref };
  }
  async finalize(request: Parameters<CreationCompositionPipelinePort["finalize"]>[0], signal: AbortSignal) {
    const execution = await this.#execution(request, signal, false);
    if (execution.status !== "ready") throw Error("composition_original_publication_pending");
    const verified = await execution.common.verify(execution.bound.input.intent, request.receipt_ref, signal);
    const output = creationCompositionOutputSchema.parse({ schema_version: 1, task_id: verified.binding.task_id, pipeline: { id: "creation.compose", version: "1.0.0" }, final_video: verified.video.artifact, thumbnail: verified.thumbnail.artifact, receipt_ref: verified.receipt_ref,
      work: { id: verified.binding.document.id, revision: verified.binding.document.revision, digest: verified.binding.document_digest }, variant: verified.binding.variant, probe: verified.video.probe, evidence: verified.video.evidence });
    const current = await this.#bind(request, signal, true);
    await this.#options.initializer.metadata.finalize({ ...current.original, result: output, completed_at: this.#options.clock.now().toISOString() });
    signal.throwIfAborted(); return output;
  }
}
