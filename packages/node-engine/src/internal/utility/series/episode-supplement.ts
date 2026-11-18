import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";
import { creationAdmissionSchema, type CreationAdmissionV2 } from "@onepix/agent-contracts";
import { checkCreationCommitAdmission, seriesDeliverySchema, shortDramaPipelineInputSchema, type ArtifactStore, type PipelineStepRuntime } from "@onepix/application";
import { artifactRefSchema, assetVersionRefSchema, pipelineCheckpointSchema, resourceRefSchema, sha256Schema, type ResourceRef } from "@onepix/domain";
import { imageGenerationRequestSchema, imageGenerationResultSchema, videoGenerationResultSchema, type ProviderConfigSnapshot } from "@onepix/model-ports";
import { seriesProductionOutputSchema } from "@onepix/pipelines";
import type { TaskResourceStore } from "@onepix/persistence";
import type { NativeManualMaterialService } from "../assets/manual-materials.js";
import type { UtilityProviderHost } from "../provider/host.js";
import { NativeProductionFiles, productionBytesDigest, productionDigest } from "../short-drama/files.js";
import { NativeProductionStageStore } from "../short-drama/records.js";
import type { BoundDramaVideoSlot, NativeDramaVideoSupplement, SupplementedDramaVideo } from "../short-drama/video-production.js";
import type { StandardArtifactManifestRegistry } from "../standard/media-service.js";
import { assertCreationAdmissionNotCancelled } from "../task-session/creation-cancellation.js";
import type { NativeSeriesEpisodeSupplementAuthority, SeriesEpisodeSupplementProof } from "./episode-supplement-authority.js";
import { publishFictionalSeriesReference } from "./episode-supplement-material.js";
import { arkSupplementSelections, runSupplementCall, supplementImageRequest, supplementStageKey, supplementVideoRequest } from "./episode-supplement-provider.js";
import type { NativeSeriesEpisodeSupplementResult } from "./episode-supplement-result.js";
import type { NativeSeriesHost } from "./host.js";

const proofSchema = z.object({
  root: creationAdmissionSchema, child: creationAdmissionSchema, checkpoint: pipelineCheckpointSchema, snapshot: resourceRefSchema,
  shotIds: z.tuple([z.string(), z.string(), z.string(), z.string()]), delivery: seriesDeliverySchema,
  deliveryReference: resourceRefSchema, identityDigest: sha256Schema, failureDigest: sha256Schema,
}).passthrough();
const grantSchema = z.object({
  schema_version: z.literal(1), proof: proofSchema, created_at: z.iso.datetime(), snapshot_digest: sha256Schema,
  selection: z.object({ image: imageGenerationRequestSchema.shape.selection, video: imageGenerationRequestSchema.shape.selection }).strict(),
}).strict();
type Grant = z.infer<typeof grantSchema>;
const referenceSchema = z.object({
  image: imageGenerationResultSchema, asset: assetVersionRefSchema, resource: resourceRefSchema,
}).strict();
const videoProofSchema = z.object({
  schema_version: z.literal(1), grant_digest: sha256Schema, shot_id: z.string(), original_board: artifactRefSchema,
  request_digest: sha256Schema, reference: referenceSchema, output: videoGenerationResultSchema,
  seconds: z.number().int().positive(),
}).strict();
const grantKey = supplementStageKey("series-episode-supplement-grant");
const referenceKey = supplementStageKey("series-episode-supplement-reference");
const maxTrustedAgeMs = 30 * 24 * 60 * 60 * 1000;
const same = (a: unknown, b: unknown) => productionDigest(a) === productionDigest(b);

interface Options {
  host: NativeSeriesHost;
  authority: NativeSeriesEpisodeSupplementAuthority;
  result: NativeSeriesEpisodeSupplementResult;
  providers: Pick<UtilityProviderHost, "restore" | "generateRecoverableArkVideo" | "prepareAcceptedVideoRecovery" | "acknowledgeDirectMediaResult">;
  materials: NativeManualMaterialService;
  artifacts: ArtifactStore;
  resources: TaskResourceStore;
  manifest: StandardArtifactManifestRegistry;
  refreshRoot?(taskId: string): Promise<void>;
}

/** The approved supplemental operations use the original child and a separate, bounded provider grant. */
export class NativeSeriesEpisodeSupplement implements NativeDramaVideoSupplement {
  private readonly active = new AsyncLocalStorage<string>();

  constructor(private readonly options: Options) {}

  private get entry() { return this.options.host.options.entry(); }

  private stages(child: CreationAdmissionV2) {
    return new NativeProductionStageStore({ artifacts: this.options.artifacts, admission: child,
      originalAdmission: id => this.entry.originalAdmission(id) });
  }

  private files(child: CreationAdmissionV2, signal: AbortSignal, write = false) {
    return new NativeProductionFiles({ ...this.options, task_id: child.task_id, admit: async () => {
      // Artifact and resource stores call admission while holding the task's
      // filesystem lock. The full provenance check reads those same stores.
      const ownership = this.entry.recoveryAdmission();
      if (!write || !ownership || !this.active.getStore()) throw Error("series_supplement_owner_required");
      signal.throwIfAborted();
      await checkCreationCommitAdmission(ownership);
    } });
  }

  private async grant(child: CreationAdmissionV2, signal: AbortSignal) {
    const saved = await this.stages(child).read(grantKey, signal);
    if (saved === undefined) return undefined;
    const grant = grantSchema.parse(saved);
    if (!same(grant.proof.child, child) || grant.snapshot_digest !== child.provider_snapshot?.digest ||
        grant.selection.image.profile_id !== grant.selection.video.profile_id ||
        grant.selection.image.provider_id !== grant.selection.video.provider_id) throw Error("series_supplement_grant_changed");
    return grant;
  }

  private async candidate(root: CreationAdmissionV2, signal: AbortSignal) {
    if ("kind" in root.request || root.request.pipeline_id !== "series-production") return undefined;
    const run = await this.entry.dependencies.tasks.loadRun(root.task_id);
    if (run?.status !== "completed") return undefined;
    const event = (await this.entry.dependencies.events?.read(root.task_id))?.findLast(row => row.kind === "pipeline");
    if (event?.kind !== "pipeline" || event.event.type !== "pipeline.completed") return undefined;
    const { delivery } = seriesProductionOutputSchema.parse(event.event.output);
    const [first, ...others] = delivery.episodes;
    if (delivery.status !== "partial" || first?.status !== "failed" || others.length !== 2 ||
        others.some(row => row.status !== "succeeded")) return undefined;
    signal.throwIfAborted();
    const child = await this.entry.originalAdmission(first.task_id);
    if (child?.series_parent?.task_id !== root.task_id || child.series_parent.node_id !== first.node_id) return undefined;
    return child;
  }

  async available(root: CreationAdmissionV2, signal: AbortSignal) {
    if (await this.options.result.hasRetained(root.task_id, signal)) return false;
    const child = await this.candidate(root, signal);
    if (!child) return false;
    const run = await this.entry.dependencies.tasks.loadRun(child.task_id);
    return run?.status === "failed" && run.error?.code === "PROVIDER_RATE_LIMITED" ||
      Boolean(await this.grant(child, signal));
  }

  async resume(root: CreationAdmissionV2, signal: AbortSignal): Promise<boolean> {
    const child = await this.candidate(root, signal);
    if (!child) return false;
    if (await this.options.result.read(root, signal)) {
      await this.options.refreshRoot?.(root.task_id);
      return true;
    }
    const entry = this.entry, owner = entry.dependencies.ownership;
    if (!owner || !entry.dependencies.kernel.resume) throw Error("series_supplement_owner_required");
    await owner.withSession(child.task_session_id, signal, active => owner.withTask(child.task_id, active, async current => {
      const run = await entry.dependencies.tasks.loadRun(child.task_id);
      let grant = await this.grant(child, current);
      if (!grant) {
        const proof = await this.options.authority.inspect(root, current);
        if (!same(proof.child, child)) throw Error("series_supplement_grant_changed");
        const snapshot = await this.snapshot(child);
        grant = grantSchema.parse({ schema_version: 1, proof, created_at: entry.dependencies.clock.now().toISOString(),
          snapshot_digest: productionDigest(snapshot), selection: arkSupplementSelections(snapshot) });
        await this.guard(grant, current);
        await this.stages(child).retain(grantKey, grant, current);
      }
      const currentGrant = grant;
      await this.active.run(productionDigest(grant), async () => {
        await this.options.authority.assertOriginal(currentGrant.proof as SeriesEpisodeSupplementProof, current);
        await this.guard(currentGrant, current);
        if (run?.status !== "completed") {
          await this.prepareReference(currentGrant, current);
          if (run?.status === "failed") await this.options.authority.reopen(currentGrant.proof as SeriesEpisodeSupplementProof, current);
          await entry.dependencies.kernel.resume!(child.task_id);
        }
        if ((await entry.dependencies.tasks.loadRun(child.task_id))?.status !== "completed") {
          throw Error("series_supplement_episode_incomplete");
        }
        await entry.controller.recover(child.task_session_id, child.operation_id, entry.recoveryAdmission());
        await this.options.result.record(root, child, current);
      });
    }));
    await this.options.refreshRoot?.(root.task_id);
    return true;
  }

  private async guard(grant: Grant, signal: AbortSignal) {
    signal.throwIfAborted();
    const ownership = this.entry.recoveryAdmission();
    if (!ownership) throw Error("series_supplement_owner_required");
    await checkCreationCommitAdmission(ownership);
    const { root, child } = grant.proof;
    const journal = this.entry.journal;
    await Promise.all([assertCreationAdmissionNotCancelled(root, journal), assertCreationAdmissionNotCancelled(child, journal)]);
    signal.throwIfAborted();
    ownership.assertActive?.();
  }

  private async snapshot(child: CreationAdmissionV2) {
    const saved = await this.entry.dependencies.savedSnapshots?.loadForTask(child.task_id);
    if (!saved || saved.snapshot_id !== child.provider_snapshot?.id || productionDigest(saved) !== child.provider_snapshot.digest) {
      throw Error("series_supplement_original_snapshot");
    }
    return saved;
  }

  private async lease<T>(grant: Grant, run: (snapshot: ProviderConfigSnapshot) => Promise<T>) {
    const snapshot = await this.snapshot(grant.proof.child);
    if (productionDigest(snapshot) !== grant.snapshot_digest || !same(arkSupplementSelections(snapshot), grant.selection)) {
      throw Error("series_supplement_ark_profile");
    }
    return run(snapshot);
  }

  private imageRequest(grant: Grant) {
    const { child } = grant.proof;
    if ("kind" in child.request) throw Error("series_supplement_grant_changed");
    const recipe = shortDramaPipelineInputSchema.parse(child.request.input);
    const costume = recipe.asset_preparation.plan.assets.filter(row => row.definition.category === "human")
      .flatMap(row => row.definition.invariants.filter(value => value.kind === "costume").map(value => value.value)).join(" ").slice(0, 1200);
    return supplementImageRequest(child.task_id, productionDigest(grant), grant.selection.image, costume);
  }

  private async prepareReference(grant: Grant, signal: AbortSignal) {
    const { child } = grant.proof, stages = this.stages(child), saved = await stages.read(referenceKey, signal);
    if (saved !== undefined) return this.verifyReference(grant, saved, signal);
    const request = this.imageRequest(grant);
    const check = () => this.guard(grant, signal);
    const files = this.files(child, signal, true);
    const image = await runSupplementCall({
      key: "reference-image", request, snapshotDigest: grant.snapshot_digest, check,
      read: key => stages.read(key, signal), retain: (key, value) => stages.retain(key, value, signal),
      fresh: () => this.lease(grant, async snapshot => {
        const lease = await this.options.providers.restore(snapshot);
        try { return await lease.resolveImage(request.selection).generate(request, signal); }
        finally { lease.release(); }
      }),
      verify: async value => {
        const result = imageGenerationResultSchema.parse(value);
        if (result.task_id !== child.task_id || result.mime_type !== "image/png" || result.diagnostics.length ||
            result.width !== request.width || result.height !== request.height) throw Error("series_supplement_reference_bytes");
        await files.readArtifact(result.artifact, signal);
        return result;
      },
    }, signal);
    await check();
    await files.retainArtifact(image.artifact, signal);
    const { bytes } = await files.readArtifact(image.artifact, signal);
    const asset = await publishFictionalSeriesReference({
      materials: this.options.materials, artifacts: this.options.artifacts, grant: productionDigest(grant),
      createdAt: grant.created_at, bytes, digest: image.artifact.digest, check,
    }, signal);
    await check();
    const resource = await files.imageResource(image.artifact, image.mime_type, signal);
    const reference = referenceSchema.parse({ image, asset, resource });
    await stages.retain(referenceKey, reference, signal);
    return reference;
  }

  private async verifyReference(grant: Grant, raw: unknown, signal: AbortSignal) {
    const { child } = grant.proof;
    const source = referenceSchema.parse(raw);
    if (source.asset.scope.kind !== "global" || source.image.artifact.task_id !== child.task_id ||
        source.resource.task_id !== child.task_id || source.image.mime_type !== "image/png" ||
        source.resource.digest !== source.image.artifact.digest) throw Error("series_supplement_reference_bytes");
    const bytes = await this.options.resources.resolve(source.resource, signal);
    if (bytes.mediaType !== "image/png" || productionBytesDigest(bytes.bytes) !== source.resource.digest) {
      throw Error("series_supplement_reference_bytes");
    }
    const stages = this.stages(child), intent = { request: this.imageRequest(grant), provider_snapshot_digest: grant.snapshot_digest };
    if (!same(await stages.read(supplementStageKey(["reference-image", "intent"]), signal), intent) ||
        !same(await stages.read(supplementStageKey(["reference-image", "result"]), signal), {
          intent_digest: productionDigest(intent), value: source.image,
        })) throw Error("series_supplement_reference_provenance");
    return source;
  }

  private request(slot: BoundDramaVideoSlot, grant: Grant, source: z.infer<typeof referenceSchema>) {
    const { admission, shot_index, input, output } = slot;
    if ("kind" in admission.request || grant.proof.shotIds[shot_index - 1] !== input.shot_id ||
        output.width !== 1080 || output.height !== 1920 || output.fps.numerator !== 24 || output.fps.denominator !== 1) {
      throw Error("series_supplement_slot_changed");
    }
    const shot = shortDramaPipelineInputSchema.parse(admission.request.input).shots[shot_index];
    if (shot?.shot_id !== input.shot_id || shot.duration_frames !== 216) throw Error("series_supplement_slot_changed");
    return supplementVideoRequest(admission.task_id, productionDigest(grant), shot.shot_id,
      grant.selection.video, source.resource, shot.action, output.width, output.height, 9);
  }

  async produce(slot: BoundDramaVideoSlot, signal: AbortSignal, runtime: PipelineStepRuntime): Promise<SupplementedDramaVideo | undefined> {
    const child = slot.admission, grant = await this.grant(child, signal);
    if (!grant || !grant.proof.shotIds.includes(slot.input.shot_id)) return undefined;
    const grantDigest = productionDigest(grant), stages = this.stages(child);
    if (this.active.getStore() !== grantDigest) throw Error("series_supplement_owner_required");
    const source = await this.verifyReference(grant, await stages.read(referenceKey, signal), signal);
    const request = this.request(slot, grant, source), check = () => this.guard(grant, signal);
    const files = this.files(child, signal, true);
    await runtime.emitProgress((slot.shot_index + 0.25) / 5, JSON.stringify({ kind: "production-node", shot_id: slot.input.shot_id, operation: "video", completed_shots: slot.shot_index }));
    const output = await runSupplementCall({
      key: slot.input.shot_id, request, snapshotDigest: grant.snapshot_digest, check,
      read: key => stages.read(key, signal), retain: (key, value) => stages.retain(key, value, signal),
      fresh: () => this.lease(grant, async snapshot => {
        if (this.entry.dependencies.clock.now().getTime() - Date.parse(grant.created_at) >= maxTrustedAgeMs) {
          throw Error("series_supplement_reference_expired");
        }
        return this.options.providers.generateRecoverableArkVideo({ snapshot, request }, signal);
      }),
      lookup: () => this.lease(grant, async snapshot => {
        const accepted = await this.options.providers.prepareAcceptedVideoRecovery({ snapshot, request, scope: "direct" }, signal);
        try { return await accepted.execute(signal); } finally { accepted.close(); }
      }),
      verify: async value => {
        const output = videoGenerationResultSchema.parse(value);
        if (output.task_id !== child.task_id || output.width !== request.width || output.height !== request.height ||
            output.diagnostics.length) throw Error("series_supplement_output_changed");
        await files.readArtifact(output.artifact, signal, 512 * 1024 * 1024);
        return output;
      },
    }, signal);
    await this.lease(grant, snapshot => this.options.providers.acknowledgeDirectMediaResult({ snapshot, request, output })).catch(() => undefined);
    await check();
    await files.retainArtifact(output.artifact, signal);
    const proof = await files.putJson(videoProofSchema.parse({
      schema_version: 1, grant_digest: grantDigest, shot_id: slot.input.shot_id, original_board: slot.storyboard,
      request_digest: productionDigest(request), reference: source, output, seconds: 9,
    }), signal);
    return this.verify(slot, proof, signal);
  }

  async verify(slot: BoundDramaVideoSlot, reference: ResourceRef, signal: AbortSignal): Promise<SupplementedDramaVideo> {
    const child = slot.admission, grant = await this.grant(child, signal);
    if (!grant) throw Error("series_supplement_grant_changed");
    const files = this.files(child, signal);
    const proof = videoProofSchema.parse(await files.readJson(reference, signal));
    const source = await this.verifyReference(grant, await this.stages(child).read(referenceKey, signal), signal);
    const request = this.request(slot, grant, source);
    const intent = { request, provider_snapshot_digest: grant.snapshot_digest };
    const saved = await this.stages(child).read(supplementStageKey([slot.input.shot_id, "result"]), signal);
    const expected = { intent_digest: productionDigest(intent), value: proof.output };
    if (proof.grant_digest !== productionDigest(grant) || proof.shot_id !== slot.input.shot_id ||
        !same(proof.original_board, slot.storyboard) || !same(proof.reference, source) ||
        proof.request_digest !== productionDigest(request) || proof.seconds !== 9 || !same(saved, expected)) {
      throw Error("series_supplement_output_changed");
    }
    await files.readArtifact(proof.output.artifact, signal, 512 * 1024 * 1024);
    return { proof: reference, output: proof.output.artifact, requested_native_duration_seconds: proof.seconds,
      request: { key: `drama_${productionDigest([proof.grant_digest, proof.shot_id])}`, kind: "direct",
        request_digest: proof.request_digest, receipt: reference } };
  }
}
