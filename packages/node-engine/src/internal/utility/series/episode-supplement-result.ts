import { z } from "zod";
import { checkCreationCommitAdmission, seriesEpisodeDeliverySchema, seriesProductionInputSchema, type SeriesDeliveryV1 } from "@onepix/application";
import { creationAdmissionAuthorization, type CreationAdmissionV2 } from "@onepix/agent-contracts";
import { resourceRefSchema, seriesRunJournalSchema, sha256Schema, taskIdSchema, type ResourceRef, type SeriesRunNodeV1 } from "@onepix/domain";
import { FileSeriesSupplementStore } from "@onepix/persistence";
import { seriesProductionOutputSchema, shortDramaPipelineOutputSchema } from "@onepix/pipelines";
import { productionDigest } from "../short-drama/files.js";
import { assertCreationAdmissionNotCancelled } from "../task-session/creation-cancellation.js";
import type { NativeSeriesHost } from "./host.js";
import { matchesSeriesNativePublication, readSeriesNativePublication, retainSeriesNativePublication, verifySeriesNativePublication } from "./native-publication.js";
import { approvedEpisodeInput, readDramaEpisodeAudioGaps } from "./episode-audio-delivery.js";

const resultSchema = z.object({
  schema_version: z.literal(1),
  kind: z.literal("series-episode-supplement"),
  root_task_id: taskIdSchema,
  root_admission_digest: sha256Schema,
  original_terminal_digest: sha256Schema,
  original_delivery: resourceRefSchema,
  child_result: resourceRefSchema,
  episodes: z.array(seriesEpisodeDeliverySchema).length(3),
}).strict();
const childResultSchema = z.object({
  schema_version: z.literal(1), kind: z.literal("series-child-result"), node_id: z.string(), plan: resourceRefSchema,
  admission_digest: sha256Schema, output: shortDramaPipelineOutputSchema, project_publication: resourceRefSchema,
}).strict();
const childPublicationIdentity = z.object({ task_id: taskIdSchema, output_owner_task_id: taskIdSchema, project_id: z.string() });
const same = (a: unknown, b: unknown) => productionDigest(a) === productionDigest(b);
const changed = (): never => { throw Error("series_supplement_result_changed"); };

interface Options { host: NativeSeriesHost }
type Episode = SeriesDeliveryV1["episodes"][number];
interface SupplementProjection {
  reference: ResourceRef;
  episode: Episode;
  episodes: SeriesDeliveryV1["episodes"];
  delivery_status: SeriesDeliveryV1["status"];
}
const deliveryStatus = (episodes: readonly Episode[]): SeriesDeliveryV1["status"] =>
  episodes.some(episode => episode.audio_gaps?.length) ? "partial" : "complete";

/** Appends verified completion evidence without replacing the original run, project manifest, or selected document. */
export class NativeSeriesEpisodeSupplementResult {
  private readonly store: FileSeriesSupplementStore;

  constructor(private readonly options: Options) {
    this.store = new FileSeriesSupplementStore(options.host.options.root);
  }

  private async original(root: CreationAdmissionV2, signal: AbortSignal, full = true, retainedDelivery?: ResourceRef) {
    const host = this.options.host, entry = host.options.entry();
    signal.throwIfAborted();
    if ("kind" in root.request || root.request.pipeline_id !== "series-production" || root.document.work_kind !== "series") return changed();
    const input = seriesProductionInputSchema.parse(root.request.input);
    if (!input.recovery || input.requested_episode_ids.length !== 3) return changed();
    await host.authorize(root, signal, "read", retainedDelivery);
    if (!retainedDelivery) await assertCreationAdmissionNotCancelled(root, entry.journal);
    const [state, run, records] = await Promise.all([
      entry.sessions.get(root.task_session_id), entry.dependencies.tasks.loadRun(root.task_id), entry.dependencies.events?.read(root.task_id),
    ]);
    const terminal = records?.findLast(row => row.task_id === root.task_id && row.kind === "pipeline");
    const operation = state?.operations.findLast(row => row.capability === "series-production" && (!retainedDelivery || row.id === root.operation_id));
    const document = retainedDelivery ? await entry.sessions.store.getDocument(root.task_session_id, root.document.revision + 1) : state?.document;
    if (!state || document?.work_kind !== "series" || (!retainedDelivery && (state.session.phase !== "completed" || state.session.pending_review)) ||
        operation?.id !== root.operation_id || operation.status !== "succeeded" || operation.cancel_requested_at ||
        run?.status !== "completed" || run.task_id !== root.task_id || run.pipeline_id !== root.request.pipeline_id ||
        run.pipeline_version !== root.request.pipeline_version || run.origin?.kind !== "creation" ||
        run.origin.operation_id !== root.operation_id || run.origin.task_session_id !== root.task_session_id ||
        terminal?.kind !== "pipeline" || terminal.event.type !== "pipeline.completed") return changed();
    const output = seriesProductionOutputSchema.parse(terminal.event.output), delivery = output.delivery;
    if (output.task_id !== root.task_id || delivery.status !== "partial" || delivery.root_publication.status !== "published" ||
        !same(output.delivery_reference, document.series.delivery) ||
        !same(delivery.requested_episode_ids, input.requested_episode_ids)) return changed();
    const episodes = delivery.episodes;
    const [failed, ...siblings] = input.requested_episode_ids.map(id => episodes.find(row => row.episode_id === id));
    if (!failed || failed.status !== "failed" || failed.output || siblings.some(row => row?.status !== "succeeded" || !row.output?.project_publication)) return changed();
    if (full && !same(await host.verify(root, output, signal), document)) return changed();
    const journal = seriesRunJournalSchema.parse(await host.json(delivery.journal, signal));
    const node = journal.nodes.find(row => row.id === failed.node_id);
    if (journal.root.task_id !== root.task_id || journal.root.identity_digest !== root.identity_digest ||
        journal.cancelled || journal.cancelled_episode_ids.length || journal.active_media_node ||
        !node || node.pipeline_id !== "short-drama" || node.episode_id !== failed.episode_id ||
        node.task_id !== failed.task_id || node.status !== "failed" || node.cancel_requested ||
        !node.checkpoint_recovery || node.result || node.late_result || !same(node.plan, journal.plan)) return changed();
    return { terminal, document, delivery, reference: output.delivery_reference, failed, node };
  }

  private async child(root: CreationAdmissionV2, node: SeriesRunNodeV1, signal: AbortSignal) {
    const host = this.options.host, entry = host.options.entry();
    const child = await entry.originalAdmission(node.task_id);
    if (!child || child.task_id !== node.task_id || child.operation_id !== node.operation_id ||
        child.task_session_id !== node.task_session_id || child.document.id !== node.work_id ||
        child.source.kind !== "series_child" || child.series_parent?.node_id !== node.id ||
        !same(child.series_parent.plan, node.plan) || !same(await host.authority.resolve(child, signal), root)) return changed();
    await assertCreationAdmissionNotCancelled(child, entry.journal);
    return child;
  }

  private async derive(root: CreationAdmissionV2, original: Awaited<ReturnType<NativeSeriesEpisodeSupplementResult["original"]>>,
    child: CreationAdmissionV2, childResult: ResourceRef, signal: AbortSignal) {
    const host = this.options.host, completed = await host.children.readCompleted(childResult, signal);
    if (!same(completed.admission, child) || !completed.project_publication) return changed();
    const output = shortDramaPipelineOutputSchema.parse(completed.output);
    return this.project(root, original, child, childResult, output, completed.project_publication, signal);
  }

  private async project(root: CreationAdmissionV2, original: Awaited<ReturnType<NativeSeriesEpisodeSupplementResult["original"]>>,
    child: CreationAdmissionV2, childResult: ResourceRef, output: z.infer<typeof shortDramaPipelineOutputSchema>, projectPublication: ResourceRef, signal: AbortSignal) {
    if (output.task_id !== child.task_id || childResult.task_id !== child.task_id) return changed();
    const cues = approvedEpisodeInput(root, original.failed.episode_id)?.audio_cues ?? [];
    const audio_gaps = cues.length ? await readDramaEpisodeAudioGaps({ cues, root, child, output,
      read: (ref, active) => this.options.host.json(ref, active),
    }, signal) : original.failed.audio_gaps;
    const episode = seriesEpisodeDeliverySchema.parse({
      episode_id: original.failed.episode_id, node_id: original.node.id, task_id: child.task_id, status: "succeeded",
      ...(audio_gaps?.length ? { audio_gaps } : {}),
      output: { final_video: output.final_video, thumbnail: output.thumbnail, publication: output.publication,
        assessment: output.assessment, project_publication: projectPublication },
    });
    const result = resultSchema.parse({
      schema_version: 1, kind: "series-episode-supplement", root_task_id: root.task_id,
      root_admission_digest: productionDigest(root), original_terminal_digest: productionDigest(original.terminal),
      original_delivery: original.reference, child_result: childResult,
      episodes: original.delivery.episodes.map(row => row.episode_id === episode.episode_id ? episode : row),
    });
    return { result, episode };
  }

  /** A protected pointer suppresses redundant execution controls without reading media. */
  async hasRetained(taskId: string, signal: AbortSignal): Promise<boolean> {
    signal.throwIfAborted();
    const saved = await this.store.load(taskId);
    signal.throwIfAborted();
    return saved !== undefined;
  }

  /** Render the committed projection from immutable JSON and native manifest records. */
  async readProjection(root: CreationAdmissionV2, signal: AbortSignal, retainedDelivery?: ResourceRef): Promise<SupplementProjection | undefined> {
    signal.throwIfAborted();
    const saved = await this.store.load(root.task_id);
    if (!saved) return undefined;
    const host = this.options.host, entry = host.options.entry();
    const [original, result] = await Promise.all([
      this.original(root, signal, false, retainedDelivery), host.json(saved.result, signal).then(value => resultSchema.parse(value)),
    ]);
    const { delivery } = original;
    if (result.root_task_id !== root.task_id || result.root_admission_digest !== productionDigest(root) ||
        result.original_terminal_digest !== productionDigest(original.terminal) || !same(result.original_delivery, original.reference) ||
        original.document.revision !== root.document.revision + 1 || delivery.manifest.task_id !== root.task_id ||
        delivery.root_publication.status !== "published") return changed();
    const [manifest, child] = await Promise.all([host.json(delivery.manifest, signal), this.child(root, original.node, signal)]);
    const expectedManifest = { schema_version: 1, kind: "series-delivery-manifest", series_id: delivery.series_id,
      requested_episode_ids: delivery.requested_episode_ids, journal: delivery.journal, episodes: delivery.episodes,
      shared_assets: delivery.shared_assets, product_acceptance: delivery.product_acceptance };
    const { digest, ...originalBody } = delivery;
    if (digest !== productionDigest(originalBody) || !same(manifest, expectedManifest) || result.child_result.task_id !== child.task_id ||
        "kind" in child.request || child.request.pipeline_id !== "short-drama") return changed();
    const [rawChildResult, run, state, records] = await Promise.all([
      host.json(result.child_result, signal), entry.dependencies.tasks.loadRun(child.task_id), entry.sessions.get(child.task_session_id),
      entry.dependencies.events?.read(child.task_id),
      verifySeriesNativePublication({ ...host.options, task_id: root.task_id }, delivery.root_publication.receipt, signal),
    ]);
    const retained = childResultSchema.parse(rawChildResult);
    const terminal = records?.findLast(row => row.task_id === child.task_id && row.kind === "pipeline");
    const operation = state?.operations.find(row => row.id === child.operation_id);
    if (run?.status !== "completed" || run.task_id !== child.task_id || run.pipeline_id !== child.request.pipeline_id ||
        run.pipeline_version !== child.request.pipeline_version || run.origin?.kind !== "creation" ||
        run.origin.operation_id !== child.operation_id || run.origin.task_session_id !== child.task_session_id ||
        !state || state.session.task_session_id !== child.task_session_id || state.session.scope !== child.scope ||
        state.session.project_id !== child.project_id || state.document.id !== child.document.id ||
        !operation?.dispatched_at || operation.status !== "succeeded" || operation.provider_id !== "desktop_pipeline" || operation.cancel_requested_at ||
        operation.provider_receipt !== child.task_id || operation.capability !== child.request.pipeline_id || operation.input_digest !== child.input_digest ||
        operation.input_revision !== child.input_revision || operation.document_revision !== child.document.revision ||
        !same(operation.resource_versions, child.document.resource_bindings) || !same(operation.authorization, creationAdmissionAuthorization(child)) ||
        operation.outcome?.status !== "succeeded" || operation.outcome.provider_receipt !== child.task_id ||
        !operation.outcome.artifacts.some(row => same(row, retained.output.final_video)) ||
        terminal?.kind !== "pipeline" || terminal.event.type !== "pipeline.completed" || !same(terminal.event.output, retained.output) ||
        retained.node_id !== original.node.id || !same(retained.plan, original.node.plan) || retained.admission_digest !== productionDigest(child) ||
        retained.project_publication.task_id !== child.task_id) return changed();
    const native = await host.json(retained.project_publication, signal);
    const identity = childPublicationIdentity.parse(native);
    if (identity.task_id !== child.task_id || identity.output_owner_task_id !== child.task_id || identity.project_id !== child.project_id ||
        !await matchesSeriesNativePublication({ ...host.options, task_id: child.task_id }, native)) return changed();
    const current = await this.project(root, original, child, result.child_result, retained.output, retained.project_publication, signal);
    if (!same(current.result, result)) return changed();
    signal.throwIfAborted();
    return { reference: saved.result, episode: current.episode, episodes: result.episodes, delivery_status: deliveryStatus(result.episodes) };
  }

  async read(root: CreationAdmissionV2, signal: AbortSignal): Promise<SupplementProjection | undefined> {
    signal.throwIfAborted();
    const saved = await this.store.load(root.task_id);
    if (!saved) return undefined;
    const original = await this.original(root, signal);
    const result = resultSchema.parse(await this.options.host.json(saved.result, signal));
    if (result.original_terminal_digest !== productionDigest(original.terminal)) return changed();
    const child = await this.child(root, original.node, signal);
    const current = await this.derive(root, original, child, result.child_result, signal);
    if (!same(current.result, result)) return changed();
    signal.throwIfAborted();
    return { reference: saved.result, episode: current.episode, episodes: result.episodes, delivery_status: deliveryStatus(result.episodes) };
  }

  async record(root: CreationAdmissionV2, rawChild: CreationAdmissionV2, signal: AbortSignal): Promise<SupplementProjection> {
    const host = this.options.host, entry = host.options.entry(), owner = entry.recoveryAdmission();
    if (!owner) return changed();
    await checkCreationCommitAdmission(owner);
    const original = await this.original(root, signal), child = await this.child(root, original.node, signal);
    if (!same(rawChild, child)) return changed();
    const existing = await this.read(root, signal);
    if (existing) return existing;
    const authorize = async () => {
      signal.throwIfAborted();
      await checkCreationCommitAdmission(owner);
      await assertCreationAdmissionNotCancelled(root, entry.journal);
      await assertCreationAdmissionNotCancelled(child, entry.journal);
      const current = await entry.sessions.get(root.task_session_id);
      if (!same(current?.document, original.document) || current?.session.phase !== "completed" || current.session.pending_review ||
          current.operations.findLast(row => row.capability === "series-production")?.id !== root.operation_id) return changed();
    };
    const terminal = (await entry.dependencies.events?.read(child.task_id))?.findLast(row => row.task_id === child.task_id && row.kind === "pipeline");
    if (terminal?.kind !== "pipeline" || terminal.event.type !== "pipeline.completed" ||
        (await entry.lookup(child)).status !== "succeeded") return changed();
    const output = shortDramaPipelineOutputSchema.parse(terminal.event.output);
    const options = { ...host.options, task_id: child.task_id, authorize };
    const native = await readSeriesNativePublication(options);
    if (native.output_owner_task_id !== child.task_id || native.project_id !== child.project_id) return changed();
    const project_publication = await retainSeriesNativePublication(options, signal);
    const childResult = await host.options.resources.putJson(child.task_id, {
      schema_version: 1, kind: "series-child-result", node_id: original.node.id, plan: original.node.plan,
      admission_digest: productionDigest(child), output, project_publication,
    }, signal, authorize);
    const { result, episode } = await this.derive(root, original, child, childResult, signal);
    const reference = await host.options.resources.putJson(root.task_id, result, signal, authorize);
    await this.store.retain(root.task_id, reference, authorize);
    return { reference, episode, episodes: result.episodes, delivery_status: deliveryStatus(result.episodes) };
  }
}
