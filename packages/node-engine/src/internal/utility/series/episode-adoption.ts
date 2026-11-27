import { adoptSeriesEpisodeDelivery, checkCreationCommitAdmission, deriveSeriesDelivery, seriesDeliverySchema, seriesEpisodeDeliverySchema, seriesProductionInputSchema, type CreationStateV2, type SeriesDeliveryV1 } from "@onepix/application";
import type { CreationAdmissionV2 } from "@onepix/agent-contracts";
import { episodeInputSnapshotSchema, productionAssessmentSchema, productionIdSchema, resourceRefSchema, type ArtifactRef, type ResourceRef, type TaskId, type TaskSessionId } from "@onepix/domain";
import { FileSeriesEpisodeAdoptionStore, FileSeriesRunStore, type SeriesEpisodeAdoptionProposal, type SeriesEpisodeAdoptionRecord } from "@onepix/persistence";
import { shortDramaPipelineOutputSchema } from "@onepix/pipelines";
import { creationCompositionOutputSchema } from "@onepix/pipelines/creation-composition";
import { normalizedProbeSchema } from "@onepix/media";
import { z } from "zod";
import { NativeProductionFiles, productionDigest } from "../short-drama/files.js";
import type { NativeProductionAssessments } from "../short-drama/assessments.js";
import type { NativeSeriesHost } from "./host.js";
import type { NativeSeriesEpisodeSupplementResult } from "./episode-supplement-result.js";
import { approvedEpisodeInput, inspectSeriesEpisodeAudio, readDramaEpisodeAudioGaps } from "./episode-audio-delivery.js";

type Episode = SeriesDeliveryV1["episodes"][number];
export type RetainedEpisodeDelivery = {episode: Episode; journal: ResourceRef; adopted: boolean; original_task_id: TaskId};
type DeliveryBase = {original: SeriesDeliveryV1; delivery: SeriesDeliveryV1; retained: ReadonlyMap<string, RetainedEpisodeDelivery>;
  pendingAcceptance: ReadonlySet<string>};
type RequestBase = {task_session_id: TaskSessionId; operation_id: string; expected_revision: number; document_revision: number};
type Request = RequestBase & {candidate_task_id: TaskId; subject_digest: string};
type Confirm = RequestBase & {proposal_id: string};
type AdoptionStore = Pick<FileSeriesEpisodeAdoptionStore, "load" | "save">;
type CurrentAssessment = Awaited<ReturnType<NativeProductionAssessments["current"]>>;
type Options = {
  host: NativeSeriesHost;
  supplement?: Pick<NativeSeriesEpisodeSupplementResult, "readProjection">;
  store?: AdoptionStore;
};

const same = (left: unknown, right: unknown) => productionDigest(left ?? null) === productionDigest(right ?? null);
const conflict = (): never => { throw Error("series_adoption_conflict"); };
const stale = (): never => { throw Error("series_adoption_stale"); };
const unsettled = (state: CreationStateV2) => state.session.pending_review ||
  state.operations.some(operation => ["prepared", "dispatched", "running", "unknown"].includes(operation.status));
const busy = (state: CreationStateV2) => state.session.phase !== "completed" || unsettled(state);
const selectionSchema = z.object({
  schema_version: z.literal(1), kind: z.literal("series-episode-selection"), original_delivery: resourceRefSchema,
  previous_selection: resourceRefSchema.nullable(), proposal_id: productionIdSchema, delivery: seriesDeliverySchema,
}).strict();

/** Selection records extend the immutable native delivery with accepted episode versions. */
export class NativeSeriesEpisodeAdoption {
  private readonly store: AdoptionStore;

  constructor(private readonly options: Options) {
    this.store = options.store ?? new FileSeriesEpisodeAdoptionStore(options.host.options.root);
  }

  private get entry() { return this.options.host.options.entry(); }

  private async childOrigin(id: TaskSessionId, signal: AbortSignal) {
    const meta = await this.entry.dependencies.metadata.get(id);
    const originalId = meta?.run_task_ids[0];
    if (!originalId || !meta?.project_id) return undefined;
    const child = await this.entry.admissions.getForTask(originalId);
    if (!child?.series_parent || child.task_session_id !== id || child.project_id !== meta.project_id ||
        child.task_id !== originalId || "kind" in child.request || child.request.pipeline_id !== "short-drama") return undefined;
    const host = this.options.host;
    const root = await host.authority.resolve(child, signal);
    const plan = (await host.plans(root).readOriginal(child.series_parent.plan, signal)).value;
    const node = plan.nodes.find(value => value.id === child.series_parent!.node_id);
    if (!node?.episode_id || !node.input_snapshot || node.pipeline_id !== "short-drama") return undefined;
    return {child, root, node, episodeId: node.episode_id, snapshot: node.input_snapshot, meta};
  }

  private async selected(id: TaskSessionId, signal: AbortSignal, initial?: CreationStateV2) {
    const state = initial ?? await this.entry.sessions.get(id);
    const reference = state?.document.work_kind === "series" ? state.document.series.delivery : undefined;
    if (!state || !reference || state.session.scope !== "project" || unsettled(state)) return undefined;
    const root = await this.entry.originalAdmission(reference.task_id);
    if (!root || root.task_session_id !== id || root.project_id !== state.session.project_id ||
        root.document.id !== state.document.id || "kind" in root.request || root.request.pipeline_id !== "series-production" ||
        !state.operations.some(operation => operation.id === root.operation_id && operation.capability === "series-production" && operation.status === "succeeded")) return undefined;
    return {root, state, reference, ...await this.base(root, reference, signal)};
  }

  private async previousDelivery(root: CreationAdmissionV2): Promise<ResourceRef | undefined> {
    if (root.document.work_kind !== "series" || "kind" in root.request || root.request.pipeline_id !== "series-production") return undefined;
    const previous = root.document.series.delivery;
    if (!previous || previous.task_id === root.task_id) return undefined;
    if (seriesProductionInputSchema.parse(root.request.input).retain_previous_delivery) return previous;
    if (root.source?.kind !== "approved_plan") return undefined;
    const bundle = root.source.bundle;
    const binding = await this.entry.planning.getBinding(bundle.agent_session_id);
    if (binding?.bundle_digest === bundle.bundle_digest && binding.attempt.task_session_id === root.task_session_id &&
        binding.attempt.series_iteration_digest && same(binding.attempt.document, root.document)) return previous;
    return undefined;
  }

  private async previousRoot(root: CreationAdmissionV2, previous: ResourceRef) {
    const prior = await this.entry.originalAdmission(previous.task_id);
    if (!prior || prior.task_session_id !== root.task_session_id || prior.scope !== root.scope || prior.project_id !== root.project_id ||
        prior.document.work_kind !== "series" || prior.document.id !== root.document.id || prior.document.revision >= root.document.revision) return stale();
    return prior;
  }

  private retainedEpisode(selection: Awaited<ReturnType<NativeSeriesEpisodeAdoption["effective"]>>, episode: Episode): RetainedEpisodeDelivery {
    const adopted = selection.selected.get(episode.episode_id);
    return selection.retained.get(episode.episode_id) ?? {episode, journal: selection.delivery.journal, adopted: Boolean(adopted),
      original_task_id: adopted?.proposal.child_original_task_id ?? episode.task_id};
  }

  private async base(root: CreationAdmissionV2, reference: ResourceRef, signal: AbortSignal, historical = false): Promise<DeliveryBase> {
    const host = this.options.host;
    await host.authorize(root, signal, "read", historical ? reference : undefined);
    const original = seriesDeliverySchema.parse(await host.json(reference, signal));
    const {digest, status, ...body} = original;
    if (original.task_id !== root.task_id || reference.task_id !== root.task_id || productionDigest({...body, status}) !== digest) return stale();
    const supplement = await this.options.supplement?.readProjection(root, signal, reference);
    const episodes = supplement?.episodes ?? original.episodes;
    const retained = new Map<string, RetainedEpisodeDelivery>();
    const pendingAcceptance = new Set<string>();
    const previous = await this.previousDelivery(root);
    if (previous) {
      const prior = await this.previousRoot(root, previous);
      const priorSelection = await this.effective(prior, previous, signal, true);
      if (priorSelection.delivery.series_id === original.series_id && !("kind" in root.request)) {
        const manifest = seriesProductionInputSchema.parse(root.request.input).manifest;
        for (const previousVersion of priorSelection.delivery.episodes) {
          const id = previousVersion.episode_id;
          if (!manifest.order.includes(id) || previousVersion.status !== "succeeded" || !previousVersion.output?.project_publication) continue;
          const currentSlot = episodes.find(row => row.episode_id === id);
          if (currentSlot && currentSlot.node_id !== previousVersion.node_id) continue;
          retained.set(id, this.retainedEpisode(priorSelection, previousVersion));
        }
        for (const episode of episodes) {
          if (episode.status === "succeeded" && !retained.has(episode.episode_id)) pendingAcceptance.add(episode.episode_id);
        }
      }
    }
    if (!retained.size && !pendingAcceptance.size) return {original, retained, pendingAcceptance,
      delivery: supplement ? await deriveSeriesDelivery({...body, episodes}) : original};
    const {assessment: _assessment, ...delivery} = body;
    const effective = [...episodes.map(episode => {
      const earlier = retained.get(episode.episode_id);
      if (earlier) return earlier.episode;
      if (!pendingAcceptance.has(episode.episode_id)) return episode;
      const {output: _candidate, ...scoped} = episode;
      return {...scoped, status: "blocked" as const, reason: "episode_acceptance_pending"};
    }),
      ...[...retained.values()].map(row => row.episode).filter(episode => !episodes.some(current => current.episode_id === episode.episode_id))];
    return {original, retained, pendingAcceptance, delivery: await deriveSeriesDelivery({...delivery,
      product_acceptance: body.product_acceptance === "unassessed" ? "unassessed" : "stale",
      requested_episode_ids: effective.map(episode => episode.episode_id), episodes: effective,
    })};
  }

  private async result(id: TaskSessionId, origin: NonNullable<Awaited<ReturnType<NativeSeriesEpisodeAdoption["childOrigin"]>>>, state: CreationStateV2, signal: AbortSignal, forView?: {assessment: CurrentAssessment}) {
    if (state.document.work_kind !== "video" || state.document.id !== origin.child.document.id ||
        state.session.scope !== "project" || state.session.project_id !== origin.root.project_id || busy(state)) return undefined;
    const accepted = forView ? forView.assessment : await this.entry.dependencies.assessments?.current(id, signal);
    const assessment = accepted?.assessment;
    if (!accepted?.current || assessment?.subject.kind !== "video" ||
        assessment.human.status !== "pass" || assessment.task_session_id !== id || assessment.work.id !== state.document.id ||
        assessment.deterministic.status === "fail" ||
        assessment.human.subject_digest !== accepted.subject_digest || productionDigest(assessment.subject) !== accepted.subject_digest) return undefined;
    const taskId = assessment.subject.output.task_id;
    const ordinal = origin.meta.run_task_ids.indexOf(taskId) + 1;
    if (!ordinal) return undefined;
    const admission = await this.entry.originalAdmission(taskId);
    if (!admission || admission.task_session_id !== id || admission.project_id !== origin.root.project_id ||
        admission.document.id !== state.document.id || "kind" in admission.request ||
        !["short-drama", "creation.compose"].includes(admission.request.pipeline_id) ||
        assessment.quality.origin.operation_id !== admission.operation_id || assessment.quality.origin.admission_digest !== productionDigest(admission)) return undefined;
    const operation = state.operations.find(op => op.id === admission.operation_id);
    if (operation?.status !== "succeeded" || operation.outcome?.status !== "succeeded" ||
        !operation.outcome.artifacts.some(ref => assessment.subject.kind === "video" && same(ref, assessment.subject.output))) return undefined;
    const terminal = (await this.entry.dependencies.events?.read(taskId))?.findLast(row => row.kind === "pipeline");
    if (terminal?.kind !== "pipeline" || terminal.event.type !== "pipeline.completed") return undefined;
    const output = admission.request.pipeline_id === "creation.compose"
      ? creationCompositionOutputSchema.parse(terminal.event.output) : shortDramaPipelineOutputSchema.parse(terminal.event.output);
    if ("variant" in output && output.variant.id === "ready_prefix") return undefined;
    const publication = "receipt_ref" in output ? output.receipt_ref : output.publication;
    if (output.task_id !== taskId || !same(output.final_video, assessment.subject.output) ||
        !same(publication, assessment.quality.origin.receipt)) return undefined;
    // The accepted native quality report authenticates the exact bytes. The guarded
    // intent binds that output's original project publication independently of later preview cache files.
    const host = this.options.host;
    const native = await host.options.intents.load(taskId);
    const project = origin.root.project_id && await host.options.projects.get(origin.root.project_id);
    if (!native || native.state !== "committed" || native.task_id !== taskId || native.project_id !== origin.root.project_id ||
        !project || native.expected_root_identity !== project.root_identity) return undefined;
    if (!forView && (await this.entry.lookup(admission)).status !== "succeeded") return undefined;
    return {taskId, ordinal, assessment, acceptanceRecord: assessment.human.record, subjectDigest: accepted.subject_digest,
      admission, originalEpisode: origin.child, output, publication, native};
  }

  private async audioGaps(root: CreationAdmissionV2, episode: Episode, candidate: NonNullable<Awaited<ReturnType<NativeSeriesEpisodeAdoption["result"]>>>, signal: AbortSignal) {
    const approved = approvedEpisodeInput(root, episode.episode_id), { admission, output } = candidate;
    if (!approved?.audio_cues?.length) return episode.audio_gaps;
    const cues = approved.audio_cues;
    if (!("receipt_ref" in output)) {
      return readDramaEpisodeAudioGaps({ cues, root, child: admission, output, read: (ref, active) => this.options.host.json(ref, active) }, signal);
    }
    // A completed local export binds the same immutable document in the admission and the verified publication.
    const original = admission.document;
    const document = original.work_kind === "video" && same(original.brief.output.fps, approved.recipe.output.fps) &&
      same(output.work, { id: original.id, revision: original.revision, digest: productionDigest(original) }) ? original : undefined;
    const probe = normalizedProbeSchema.safeParse(output.probe);
    const originalEpisode = candidate.originalEpisode;
    const admitted = cues.some(cue => cue.source?.episode_version) && originalEpisode.series_parent?.task_id === root.task_id &&
      originalEpisode.series_parent.node_id === episode.node_id && originalEpisode.document.work_kind === "video"
      ? originalEpisode.document : undefined;
    return inspectSeriesEpisodeAudio(cues, root.document.artifacts, {
      ...(document ? { document } : {}), ...(admitted ? { admitted } : {}),
      hasAudio: probe.success && probe.data.streams.some(stream => stream.codec_type === "audio"),
      acceptedLocalRepair: output.variant.purpose === "export",
    });
  }

  private async compareStory(origin: NonNullable<Awaited<ReturnType<NativeSeriesEpisodeAdoption["childOrigin"]>>>, root: CreationAdmissionV2, signal: AbortSignal): Promise<boolean> {
    if (origin.root.task_session_id !== root.task_session_id || origin.root.project_id !== root.project_id) return false;
    if (origin.root.task_id === root.task_id) return true;
    const host = this.options.host;
    const current = await new FileSeriesRunStore(host.options.root).load(`series_run_${root.identity_digest.slice(0,40)}`);
    const target = current?.nodes.find(row => row.episode_id === origin.episodeId && row.id === origin.node.id);
    if (!current || current.root.identity_digest !== root.identity_digest || !target?.input_snapshot) return false;
    const prepared = await host.plans(root).readOriginal(target.plan, signal);
    if (!prepared.value.nodes.some(row => row.id === target.id && same(row.input_snapshot, target.input_snapshot))) return false;
    const old = episodeInputSnapshotSchema.parse(await host.json(origin.snapshot, signal));
    const selected = episodeInputSnapshotSchema.parse(await host.json(target.input_snapshot, signal));
    for (const value of [old, selected]) {
      const {digest, ...body} = value;
      if (productionDigest(body) !== digest) return false;
    }
    const continuity = (value: typeof old) => ({
      series_id: value.series_id, episode_id: value.episode_id, input_state_digest: value.input_state_digest,
      output_state_digest: value.output_state_digest, entity_bindings: value.entity_bindings,
      assets: value.assets.map(asset => [asset.entity_id, asset.version]), voices: value.voices, styles: value.styles,
    });
    return same(continuity(old), continuity(selected));
  }

  private usesRetainedOrigin(origin: NonNullable<Awaited<ReturnType<NativeSeriesEpisodeAdoption["childOrigin"]>>>,
    selected: NonNullable<Awaited<ReturnType<NativeSeriesEpisodeAdoption["selected"]>>>) {
    return selected.retained.get(origin.episodeId)?.original_task_id === origin.child.task_id &&
      !selected.original.episodes.some(episode => episode.episode_id === origin.episodeId && episode.status === "succeeded");
  }

  private async projection(base: SeriesDeliveryV1, record: SeriesEpisodeAdoptionRecord | undefined, signal: AbortSignal) {
    let delivery = base;
    const selected = new Map<string, {proposal: SeriesEpisodeAdoptionProposal; episode: Episode}>();
    const last = record?.confirmations.at(-1);
    if (last && record) {
      const stored = selectionSchema.parse(await this.options.host.json(last.selection, signal));
      const {digest, ...body} = stored.delivery;
      if (!same(stored.original_delivery, record.original_delivery) || !same(stored.previous_selection, record.confirmations.at(-2)?.selection) ||
          stored.proposal_id !== last.proposal_id || body.task_id !== base.task_id || productionDigest(body) !== digest ||
          !body.episodes.some(episode => same(episode, last.episode))) return stale();
    }
    for (const confirmation of record?.confirmations ?? []) {
      const proposal = record?.proposals.find(row => row.proposal_id === confirmation.proposal_id);
      const previous = delivery.episodes.find(row => row.episode_id === proposal?.episode_id);
      if (!proposal || !previous) return stale();
      delivery = await adoptSeriesEpisodeDelivery(delivery, previous, confirmation.episode);
      selected.set(proposal.episode_id, {proposal, episode: confirmation.episode});
    }
    return {delivery, selected, selection: last?.selection};
  }

  private async record(root: CreationAdmissionV2, reference: ResourceRef) {
    const value = await this.store.load(root.task_id);
    if (value && (value.root_identity_digest !== root.identity_digest || !same(value.original_delivery, reference))) return stale();
    return value;
  }

  private async effective(root: CreationAdmissionV2, reference: ResourceRef, signal: AbortSignal, historical = false) {
    const record = await this.record(root, reference);
    const base = await this.base(root, reference, signal, historical);
    const projection = await this.projection(base.delivery, record, signal);
    const retained = new Map(base.retained);
    for (const [id, accepted] of projection.selected) {
      const earlier = retained.get(id);
      if (earlier?.original_task_id === accepted.proposal.child_original_task_id &&
          !base.original.episodes.some(episode => episode.episode_id === id && episode.status === "succeeded")) {
        retained.set(id, {...earlier, adopted: true, episode: accepted.episode});
      } else retained.delete(id);
    }
    const pendingAcceptance = new Set([...base.pendingAcceptance].filter(id => !projection.selected.has(id)));
    return {...projection, retained, pendingAcceptance};
  }

  async readProjection(root: CreationAdmissionV2, signal: AbortSignal) {
    const state = await this.entry.sessions.get(root.task_session_id);
    const reference = state?.document.work_kind === "series" ? state.document.series.delivery : undefined;
    if (!reference) return undefined;
    if (reference.task_id !== root.task_id) {
      if (!same(reference, await this.previousDelivery(root)) || "kind" in root.request) return undefined;
      const prior = await this.previousRoot(root, reference);
      const previous = await this.effective(prior, reference, signal, true);
      if (previous.delivery.series_id !== seriesProductionInputSchema.parse(root.request.input).series_id) return undefined;
      return {delivery: previous.delivery, selected: new Map<string, never>(), selection: previous.selection,
        pendingAcceptance: previous.pendingAcceptance,
        retained: new Map(previous.delivery.episodes.filter(episode => episode.status === "succeeded" && episode.output?.project_publication)
          .map(episode => [episode.episode_id, this.retainedEpisode(previous, episode)]))};
    }
    const projection = await this.effective(root, reference, signal);
    if (projection.selection || projection.retained.size || projection.pendingAcceptance.size) return projection;
    return undefined;
  }

  async verifyPreview(root: CreationAdmissionV2, artifact: ArtifactRef, signal: AbortSignal): Promise<boolean> {
    const projection = await this.readProjection(root, signal);
    if (!projection || ![...projection.selected.values(), ...projection.retained.values()].some(row => row.episode.output &&
        [row.episode.output.final_video, row.episode.output.thumbnail].some(ref => same(ref, artifact)))) return false;
    const files = new NativeProductionFiles({...this.options.host.options, task_id: artifact.task_id, admit: async () => { throw Error("series_adoption_read_only"); }});
    await files.resolveRecord(artifact, signal, 128 * 1024 * 1024);
    return true;
  }

  async read(id: TaskSessionId, signal: AbortSignal, ...provided: [] | [assessment: CurrentAssessment]) {
    const state = await this.entry.sessions.get(id);
    if (!state) return undefined;
    if (state.document.work_kind === "series") {
      const selected = await this.selected(id, signal, state);
      if (!selected) return undefined;
      const record = await this.record(selected.root, selected.reference);
      const current = await this.projection(selected.delivery, record, signal);
      const proposals = (record?.proposals ?? []).filter(row => !record?.confirmations.some(receipt => receipt.proposal_id === row.proposal_id) &&
        row.parent_document_digest === productionDigest(state.document) &&
        current.delivery.episodes.some(ep => same(ep, row.base_episode)));
      const childIds = [...new Set(proposals.map(row => row.child_task_session_id))];
      const childStates = new Map(await Promise.all(childIds.map(async childId => [childId, await this.entry.sessions.get(childId)] as const)));
      const pending = proposals.filter(row => {
        const child = childStates.get(row.child_task_session_id);
        return child?.document.revision === row.document_revision && !busy(child);
      }).map(row => ({
        proposal_id: row.proposal_id, episode_id: row.episode_id, episode_title: row.episode_title,
        child_task_session_id: row.child_task_session_id, task_id: row.task_id, output_ordinal: row.output_ordinal, submitted_at: row.submitted_at,
      }));
      return {kind: "series" as const, pending, ...(current.selection ? {selection: current.selection} : {})};
    }
    if (state.document.work_kind !== "video") return undefined;
    try {
      return await this.readEpisode(id, state, signal, provided.length ? {assessment: provided[0]} : undefined);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && /^(series_|creation_original_|production_)/.test(error.message)) return undefined;
      throw error;
    }
  }

  private async readEpisode(id: TaskSessionId, state: CreationStateV2, signal: AbortSignal, supplied?: {assessment: CurrentAssessment}) {
    const origin = await this.childOrigin(id, signal);
    if (!origin) return undefined;
    const view = {kind: "episode" as const, parent_task_session_id: origin.root.task_session_id};
    const assessment = supplied ? supplied.assessment : await this.entry.dependencies.assessments?.current(id, signal);
    if (!assessment?.current || assessment.assessment.human.status !== "pass") return view;
    const selected = await this.selected(origin.root.task_session_id, signal);
    if (!selected || (!this.usesRetainedOrigin(origin, selected) && !await this.compareStory(origin, selected.root, signal))) return view;
    const result = await this.result(id, origin, state, signal, {assessment});
    if (!result) return view;
    const record = await this.record(selected.root, selected.reference);
    const projection = await this.projection(selected.delivery, record, signal);
    const current = projection.delivery.episodes.find(ep => ep.episode_id === origin.episodeId && ep.node_id === origin.node.id);
    if (!current) return view;
    const proposal = record?.proposals.findLast(row => row.task_id === result.taskId && row.subject_digest === result.subjectDigest && same(row.base_episode, current));
    const accepted = current.task_id === result.taskId && same(current.output?.final_video, result.output.final_video);
    const status = accepted ? "adopted" as const : proposal ? "pending" as const : "available" as const;
    return {...view, candidate: {task_id: result.taskId, episode_id: origin.episodeId, episode_title: this.title(selected.root, origin.episodeId),
      parent_task_session_id: view.parent_task_session_id, subject_digest: result.subjectDigest, status,
      ...(proposal ? {proposal_id: proposal.proposal_id} : {})}};
  }

  /** Called under the episode and child session leases after recording human acceptance. */
  async acceptCurrentEpisode(id: TaskSessionId, signal: AbortSignal): Promise<TaskSessionId | undefined> {
    const state = await this.entry.sessions.get(id);
    if (!state || state.document.work_kind !== "video" || busy(state)) return undefined;
    const origin = await this.childOrigin(id, signal);
    if (!origin) return undefined;
    const parentId = origin.root.task_session_id;
    const selected = await this.selected(parentId, signal);
    if (!selected) return undefined;
    const retainedOrigin = this.usesRetainedOrigin(origin, selected);
    if (!retainedOrigin && !await this.compareStory(origin, selected.root, signal)) return undefined;
    const result = await this.result(id, origin, state, signal);
    if (!result) return undefined;
    const parentDigest = productionDigest(selected.state.document);
    for (let retry = 0; retry < 8; retry++) {
      signal.throwIfAborted();
      const record = await this.record(selected.root, selected.reference);
      const current = await this.projection(selected.delivery, record, signal);
      const episode = current.delivery.episodes.find(row => row.episode_id === origin.episodeId && row.node_id === origin.node.id);
      if (!episode) return undefined;
      if (episode.task_id === result.taskId && same(episode.output?.final_video, result.output.final_video)) return parentId;

      const active = current.selected.get(origin.episodeId)?.proposal;
      if (active) {
        if (active.child_original_task_id !== origin.child.task_id || result.ordinal <= active.output_ordinal) return undefined;
      } else if (!retainedOrigin && origin.root.task_id !== selected.root.task_id) return undefined;

      const retained = record?.proposals.findLast(row => row.child_task_session_id === id && row.child_original_task_id === origin.child.task_id &&
        row.task_id === result.taskId && row.output_ordinal === result.ordinal &&
        row.document_revision === state.document.revision && row.subject_digest === result.subjectDigest &&
        same(row.assessment, result.acceptanceRecord) && row.parent_document_digest === parentDigest && same(row.base_episode, episode) &&
        !record.confirmations.some(confirmation => confirmation.proposal_id === row.proposal_id));
      const digest = productionDigest({root: selected.root.identity_digest, parent: parentDigest, episode,
        child: id, document_revision: state.document.revision, result: result.taskId, assessment: result.acceptanceRecord});
      const proposal = retained ?? this.proposal(selected, origin, state, result, episode, `auto_propose_${digest.slice(0,40)}`, digest);
      if (await this.commitSelection(selected, state, result, current, record, proposal,
        {operation_id: `auto_accept_${digest.slice(0,40)}`, request_digest: digest}, signal)) return parentId;
    }
    return conflict();
  }

  async request(request: Request, signal: AbortSignal): Promise<void> {
    const id = request.task_session_id, state = await this.entry.sessions.get(id);
    if (!state || state.revision !== request.expected_revision || state.document.revision !== request.document_revision) return conflict();
    const origin = await this.childOrigin(id, signal);
    const selected = origin && await this.selected(origin.root.task_session_id, signal);
    if (!origin || !selected || !await this.compareStory(origin, selected.root, signal)) return stale();
    const record = await this.record(selected.root, selected.reference);
    const requestDigest = productionDigest(request);
    const previous = record?.proposals.find(row => row.operation_id === request.operation_id);
    if (previous) {
      if (previous.request_digest !== requestDigest) return conflict();
      return;
    }
    const result = await this.result(id, origin, state, signal);
    if (!result || result.taskId !== request.candidate_task_id || result.subjectDigest !== request.subject_digest || result.assessment.human.status !== "pass") return stale();
    const current = await this.projection(selected.delivery, record, signal);
    const episode = current.delivery.episodes.find(row => row.episode_id === origin.episodeId && row.node_id === origin.node.id);
    if (!episode || episode.task_id === result.taskId && same(episode.output?.final_video, result.output.final_video)) return stale();
    const parentDigest = productionDigest(selected.state.document);
    if (record?.proposals.some(row => row.task_id === result.taskId && row.subject_digest === result.subjectDigest &&
        row.parent_document_digest === parentDigest && same(row.base_episode, episode))) return;
    const proposal = this.proposal(selected, origin, state, result, episode, request.operation_id, requestDigest);
    const authority = this.entry.recoveryAdmission();
    const check = async () => {
      signal.throwIfAborted();
      await checkCreationCommitAdmission(authority);
      const [child, parent] = await Promise.all([this.entry.sessions.get(id), this.entry.sessions.get(selected.root.task_session_id)]);
      if (!child || child.revision !== state.revision || !parent || unsettled(parent) || productionDigest(parent.document) !== parentDigest) return conflict();
    };
    const base = record ?? {schema_version: 1, root_task_id: selected.root.task_id, original_delivery: selected.reference,
      root_identity_digest: selected.root.identity_digest, revision: 0, proposals: [], confirmations: []};
    if (!await this.store.save(record, {...base, revision: base.revision + 1, proposals: [...base.proposals, proposal]}, check)) return conflict();
  }

  async confirm(request: Confirm, signal: AbortSignal): Promise<void> {
    const selected = await this.selected(request.task_session_id, signal);
    if (!selected || selected.state.revision !== request.expected_revision || selected.state.document.revision !== request.document_revision) return conflict();
    const record = await this.record(selected.root, selected.reference);
    const requestDigest = productionDigest(request);
    const previous = record?.confirmations.find(row => row.operation_id === request.operation_id);
    if (previous) {
      if (previous.request_digest !== requestDigest) return conflict();
      return;
    }
    const proposal = record?.proposals.find(row => row.proposal_id === request.proposal_id);
    if (!record || !proposal || proposal.parent_document_digest !== productionDigest(selected.state.document) ||
        record.confirmations.some(row => row.proposal_id === proposal.proposal_id)) return stale();
    const apply = async (active: AbortSignal) => {
      const childState = await this.entry.sessions.get(proposal.child_task_session_id);
      const origin = await this.childOrigin(proposal.child_task_session_id, active);
      if (!childState || childState.document.revision !== proposal.document_revision || !origin || origin.child.task_id !== proposal.child_original_task_id ||
          !await this.compareStory(origin, selected.root, active)) return stale();
      const result = await this.result(proposal.child_task_session_id, origin, childState, active);
      if (!result || result.taskId !== proposal.task_id || result.subjectDigest !== proposal.subject_digest ||
          result.assessment.human.status !== "pass" || !same(result.assessment.human.record, proposal.assessment)) return stale();
      const current = await this.projection(selected.delivery, record, active);
      if (!current.delivery.episodes.some(row => same(row, proposal.base_episode))) return stale();
      if (!await this.commitSelection(selected, childState, result, current, record, proposal,
        {operation_id: request.operation_id, request_digest: requestDigest}, active)) return conflict();
    };
    // Submission only holds the child. Confirmation may acquire it under the parent, never in reverse.
    const owner = this.entry.dependencies.ownership;
    if (owner) await owner.withSession(proposal.child_task_session_id, signal, apply);
    else await apply(signal);
  }

  private proposal(selected: NonNullable<Awaited<ReturnType<NativeSeriesEpisodeAdoption["selected"]>>>,
    origin: NonNullable<Awaited<ReturnType<NativeSeriesEpisodeAdoption["childOrigin"]>>>, state: CreationStateV2,
    result: NonNullable<Awaited<ReturnType<NativeSeriesEpisodeAdoption["result"]>>>, episode: Episode,
    operation_id: string, request_digest: string): SeriesEpisodeAdoptionProposal {
    return {
      proposal_id: `episode_adoption_${request_digest.slice(0,40)}`, operation_id, request_digest,
      episode_id: episode.episode_id, episode_title: this.title(selected.root, episode.episode_id), child_task_session_id: origin.child.task_session_id,
      child_original_task_id: origin.child.task_id, task_id: result.taskId, output_ordinal: result.ordinal, document_revision: state.document.revision,
      subject_digest: result.subjectDigest, assessment: result.acceptanceRecord, submitted_at: this.entry.dependencies.clock.now().toISOString(),
      parent_document_digest: productionDigest(selected.state.document), base_episode: episode,
    };
  }

  private async commitSelection(selected: NonNullable<Awaited<ReturnType<NativeSeriesEpisodeAdoption["selected"]>>>, childState: CreationStateV2,
    result: NonNullable<Awaited<ReturnType<NativeSeriesEpisodeAdoption["result"]>>>, current: Awaited<ReturnType<NativeSeriesEpisodeAdoption["projection"]>>,
    record: SeriesEpisodeAdoptionRecord | undefined, proposal: SeriesEpisodeAdoptionProposal,
    identity: {operation_id: string; request_digest: string}, signal: AbortSignal) {
    const authority = this.entry.recoveryAdmission();
    const check = async () => {
      signal.throwIfAborted();
      await checkCreationCommitAdmission(authority);
      const [parent, child] = await Promise.all([this.entry.sessions.get(selected.root.task_session_id), this.entry.sessions.get(proposal.child_task_session_id)]);
      if (parent?.revision !== selected.state.revision || child?.revision !== childState.revision ||
          !same(parent?.document, selected.state.document) || !same(child?.document, childState.document)) return conflict();
    };
    const resources = this.options.host.options.resources;
    const [assessment, project_publication] = await Promise.all([
      resources.putJson(result.taskId, result.assessment, signal, check),
      resources.putJson(result.taskId, result.native, signal, check),
    ]);
    const audio_gaps = await this.audioGaps(selected.root, proposal.base_episode, result, signal);
    const episode = seriesEpisodeDeliverySchema.parse({episode_id: proposal.episode_id, node_id: proposal.base_episode.node_id,
      task_id: result.taskId, status: "succeeded", ...(audio_gaps?.length ? {audio_gaps} : {}), output: {final_video: result.output.final_video,
        thumbnail: result.output.thumbnail, publication: result.publication, assessment, project_publication}});
    const delivery = await adoptSeriesEpisodeDelivery(current.delivery, proposal.base_episode, episode);
    const selection = await resources.putJson(selected.root.task_id, selectionSchema.parse({schema_version: 1, kind: "series-episode-selection",
      original_delivery: selected.reference, previous_selection: current.selection ?? null, proposal_id: proposal.proposal_id, delivery}), signal, check);
    const confirmation = {proposal_id: proposal.proposal_id, ...identity,
      confirmed_at: this.entry.dependencies.clock.now().toISOString(), episode, selection};
    const base = record ?? {schema_version: 1, root_task_id: selected.root.task_id, original_delivery: selected.reference,
      root_identity_digest: selected.root.identity_digest, revision: 0, proposals: [], confirmations: []} as const;
    const existing = base.proposals.some(row => row.proposal_id === proposal.proposal_id);
    return this.store.save(record, {...base, revision: base.revision + (existing ? 1 : 2),
      proposals: existing ? [...base.proposals] : [...base.proposals, proposal], confirmations: [...base.confirmations, confirmation]}, check);
  }

  async protectDeletion(id: TaskSessionId, signal: AbortSignal): Promise<void> {
    await this.protect(id, signal);
  }

  async protectOutputDeletion(taskId: TaskId, signal: AbortSignal): Promise<void> {
    const admission = await this.entry.originalAdmission(taskId);
    if (admission) await this.protect(admission.task_session_id, signal, taskId);
  }

  private async protect(id: TaskSessionId, signal: AbortSignal, taskId?: TaskId): Promise<void> {
    const childMeta = await this.entry.dependencies.metadata.get(id);
    const originalId = childMeta?.run_task_ids[0];
    if (!originalId || !childMeta?.project_id) return;
    const child = await this.entry.admissions.getForTask(originalId).catch((error: unknown) => {
      if (error instanceof Error && ["admission_task_binding_incomplete", "creation_context_evidence_quarantined"].includes(error.message)) return undefined;
      throw error;
    });
    if (!child?.series_parent || child.task_id !== originalId || child.task_session_id !== id || child.project_id !== childMeta.project_id) return;
    const root = await this.entry.admissions.get(child.series_parent.operation_id);
    if (!root || root.task_id !== child.series_parent.task_id || root.identity_digest !== child.series_parent.identity_digest) return;
    const meta = await this.entry.dependencies.metadata.get(root.task_session_id);
    for (const rootId of meta?.run_task_ids ?? []) {
      signal.throwIfAborted();
      const record = await this.store.load(rootId);
      if (record?.proposals.some(proposal => proposal.child_task_session_id === id && (!taskId || taskId === proposal.task_id || taskId === proposal.child_original_task_id) &&
          record.confirmations.some(receipt => receipt.proposal_id === proposal.proposal_id))) throw Error("series_adoption_version_retained");
    }
  }

  private title(root: CreationAdmissionV2, id: string): string {
    const input = seriesProductionInputSchema.parse("kind" in root.request ? undefined : root.request.input);
    return input.manifest.episodes.find(row => row.episode_id === id)?.title ?? id;
  }
}

export async function adoptedEpisodeAssessment(host: NativeSeriesHost, episode: Episode, signal: AbortSignal) {
  if (!episode.output) return undefined;
  const value = productionAssessmentSchema.parse(await host.json(episode.output.assessment, signal));
  if (value.subject.kind !== "video" || !same(value.subject.output, episode.output.final_video) || value.human.status !== "pass") return stale();
  return value;
}
