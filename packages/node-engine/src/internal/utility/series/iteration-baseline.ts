import { creationAdmissionAuthorization, creationAdmissionIdentity, preflightSafeJsonValue, type CreationAdmissionV2 } from "@onepix/agent-contracts";
import { seriesChildIdentity, seriesProductionInputSchema, type CreationStateV2, type SeriesAudioCue, type SeriesProductionInputV1 } from "@onepix/application";
import { artifactRefSchema, seriesAudioCueLimit, type ArtifactRef, type OutputSpecV1, type TaskId, type TaskSessionV1, type VideoCreationDocumentV2 } from "@onepix/domain";
import { productionDigest } from "../short-drama/files.js";
import type { NativeSeriesHost } from "./host.js";

type EpisodeVersion = {
  episode_id: string;
  task_id: TaskId;
  task_session_id: string;
  work: { id: string; revision: number; digest: string };
};

export type SeriesIterationBaseline = EpisodeVersion & {
  original: CreationAdmissionV2;
  producer: CreationAdmissionV2;
  document: VideoCreationDocumentV2;
  final_video: ArtifactRef;
  recipe: SeriesProductionInputV1["episodes"][number]["recipe"];
};

const matches = (a: unknown, b: unknown) => productionDigest(a) === productionDigest(b);
const rootInput = (root: CreationAdmissionV2) =>
  "kind" in root.request || root.request.pipeline_id !== "series-production" ? undefined : seriesProductionInputSchema.parse(root.request.input);
const finalPipelines = new Set(["short-drama", "creation.compose"]);
const episodeNodeId = (episodeId: string) => `episode_${productionDigest(episodeId).slice(0,40)}`;

/** Bind the creative iteration to terminal, retained work. An unrendered child draft cannot move the baseline. */
export class NativeSeriesIterationBaseline {
  constructor(private readonly options: { host: NativeSeriesHost }) {}

  async read(parent: TaskSessionV1, state: CreationStateV2, signal: AbortSignal, nodeId?: string): Promise<SeriesIterationBaseline[]> {
    const { host } = this.options;
    const entry = host.options.entry();
    const delivery = state.document.work_kind === "series" ? state.document.series.delivery : undefined;
    const latestIndex = delivery ? parent.run_task_ids.indexOf(delivery.task_id) : -1;
    if (!delivery || latestIndex < 0 || state.session.scope !== "project" || !parent.project_id ||
        state.session.project_id !== parent.project_id || state.session.task_session_id !== parent.task_session_id) return [];
    const selected = await entry.originalAdmission(delivery.task_id);
    if (!selected) return [];
    const selectedInput = rootInput(selected);
    if (!selectedInput || !this.belongsToParent(selected, parent, state)) return [];
    await host.authorize(selected, signal, "read");

    const episodes = new Map<string, SeriesIterationBaseline>();
    let ids: readonly string[] | undefined;
    for (let ordinal=parent.run_task_ids.length-1;ordinal>=0;ordinal--) {
      const rootTaskId=parent.run_task_ids[ordinal]!;
      signal.throwIfAborted();
      if (ids?.every(id => episodes.has(id))) break;
      const root = rootTaskId === selected.task_id ? selected : await entry.originalAdmission(rootTaskId);
      if (!root || !this.belongsToParent(root, parent, state) ||
          !state.operations.some(operation => operation.id === root.operation_id && operation.status === "succeeded" && operation.provider_receipt === rootTaskId)) continue;
      const input = rootInput(root);
      if (!input || input.series_id !== selectedInput.series_id) continue;
      // Formal delivery may still reference an earlier root while a new creative cut awaits acceptance.
      if (ordinal > latestIndex) await host.authorize(root,signal,"retain");
      ids ??= nodeId === undefined ? input.manifest.order : input.manifest.order.filter(id => episodeNodeId(id) === nodeId);
      for (const episodeId of input.requested_episode_ids) {
        if (!ids.includes(episodeId) || episodes.has(episodeId)) continue;
        const derived = await seriesChildIdentity(root.identity_digest, episodeNodeId(episodeId));
        try {
          const child = await entry.originalAdmission(derived.task_id);
          if (!child?.series_parent || child.task_session_id !== derived.task_session_id || child.operation_id !== derived.operation_id ||
              child.document.id !== derived.work_id || child.series_parent.task_id !== root.task_id || child.project_id !== parent.project_id ||
              !matches(await host.authority.resolve(child, signal), root)) continue;
          const edition = await this.readChild(episodeId, child, input.episodes.find(value => value.episode_id === episodeId)!.recipe, signal);
          if (edition) episodes.set(episodeId, edition);
        } catch (error) {
          signal.throwIfAborted();
          if (!(error instanceof Error) || error.message !== "Storage operation failed" &&
              !/^(?:series_child_|series_original_resource|resource_|task_resource_|agent_record_)/u.test(error.message) &&
              (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
    }
    return (ids ?? []).flatMap(id => episodes.get(id) ?? []);
  }

  /** A sealed recipe can read the exact historical source even after the family advances. */
  async readPinnedAudio(root: CreationAdmissionV2, episodeId: string, cue: SeriesAudioCue, signal: AbortSignal) {
    const source = cue.source, pinned = source?.episode_version;
    const { host } = this.options;
    const entry = host.options.entry();
    if (!source || !pinned || !rootInput(root)?.requested_episode_ids.includes(episodeId)) return undefined;
    const selected = await entry.originalAdmission(pinned.task_id);
    if (!selected || selected.scope !== "project" || selected.project_id !== root.project_id) return undefined;
    const [childMeta, parentMeta] = await Promise.all([
      entry.dependencies.metadata.get(selected.task_session_id), entry.dependencies.metadata.get(root.task_session_id),
    ]);
    const originalTask = childMeta?.run_task_ids[0];
    const child = originalTask ? await entry.originalAdmission(originalTask) : undefined;
    if (!child?.series_parent || child.task_session_id !== selected.task_session_id || child.project_id !== root.project_id) return undefined;
    const origin = await host.authority.resolve(child, signal);
    const previousIndex = parentMeta?.run_task_ids.indexOf(origin.task_id) ?? -1;
    const newIndex = parentMeta?.run_task_ids.indexOf(root.task_id) ?? -1;
    const input = rootInput(origin), recipe = input?.episodes.find(episode => episode.episode_id === episodeId)?.recipe;
    if (origin.task_session_id !== root.task_session_id || origin.project_id !== root.project_id || origin.document.id !== root.document.id ||
        previousIndex < 0 || previousIndex >= newIndex || input?.series_id !== rootInput(root)?.series_id ||
        child.series_parent.node_id !== episodeNodeId(episodeId) || !recipe) return undefined;
    const edition = await this.readChild(episodeId, child, recipe, signal, pinned);
    if (!edition || !edition.document.audio_tracks.some(track => track.role === cue.role &&
        track.clips.some(clip => clip.artifact.id === source.id && clip.artifact.revision === source.revision))) return undefined;
    const artifact = edition.document.artifacts.find(item => item.id === source.id && item.revision === source.revision);
    return artifact?.kind === "audio" ? { edition, artifact } : undefined;
  }

  private belongsToParent(root: CreationAdmissionV2, parent: TaskSessionV1, state: CreationStateV2) {
    return root.task_session_id === parent.task_session_id && root.scope === "project" && root.project_id === parent.project_id &&
      !root.series_parent && root.document.work_kind === "series" && root.document.id === state.document.id;
  }

  private async readChild(episodeId: string, original: CreationAdmissionV2, recipe: SeriesIterationBaseline["recipe"], signal: AbortSignal,
      pinned?: Pick<EpisodeVersion, "task_id" | "work">): Promise<SeriesIterationBaseline | undefined> {
    const entry = this.options.host.options.entry();
    const [state, metadata] = await Promise.all([
      entry.sessions.get(original.task_session_id), entry.dependencies.metadata.get(original.task_session_id),
    ]);
    if (!state || !metadata || state.document.id !== original.document.id || state.session.task_session_id !== original.task_session_id || state.session.scope !== "project" ||
        metadata.project_id !== original.project_id || state.session.project_id !== original.project_id ||
        metadata.run_task_ids[0] !== original.task_id) return undefined;
    for (const operation of [...state.operations].reverse()) {
      signal.throwIfAborted();
      const taskId = operation.provider_receipt;
      if (operation.provider_id !== "desktop_pipeline" || operation.status !== "succeeded" || operation.cancel_requested_at ||
          !finalPipelines.has(operation.capability) || operation.outcome?.status !== "succeeded" || !taskId ||
          taskId !== operation.outcome.provider_receipt || pinned && pinned.task_id !== taskId ||
          !metadata.run_task_ids.includes(taskId) || operation.provider_calls?.some(call => call.status === "unknown" || call.status === "dispatched")) continue;
      const receipt = state.receipts.find(value => value.operation_id === `adopt_${productionDigest(operation.id)}`);
      if (!receipt || receipt.current_stage !== "final" || receipt.document_revision > state.document.revision) continue;
      const [producer, run, archived, events] = await Promise.all([
        entry.originalAdmission(taskId), entry.dependencies.tasks.loadRun(taskId),
        entry.sessions.store.getDocument(original.task_session_id, receipt.document_revision), entry.dependencies.events?.read(taskId),
      ]);
      if (!producer || "kind" in producer.request || producer.operation_id !== operation.id || producer.task_id !== taskId ||
          producer.task_session_id !== original.task_session_id || producer.scope !== "project" || producer.project_id !== original.project_id ||
          producer.document.id !== original.document.id || producer.document.revision !== operation.document_revision ||
          producer.input_digest !== operation.input_digest || producer.input_digest !== productionDigest(producer.request) ||
          producer.identity_digest !== productionDigest(creationAdmissionIdentity(producer)) ||
          !matches(operation.authorization, creationAdmissionAuthorization(producer)) ||
          producer.source.kind === "stage" && operation.admission_digest !== producer.identity_digest ||
          run?.status !== "completed" || run.task_id !== taskId || run.origin?.kind !== "creation" || run.origin.operation_id !== operation.id ||
          run.origin.task_session_id !== original.task_session_id || run.pipeline_id !== operation.capability ||
          producer.request.pipeline_id !== run.pipeline_id || producer.request.pipeline_version !== run.pipeline_version ||
          archived?.work_kind !== "video" || archived.id !== original.document.id || archived.revision !== receipt.document_revision) continue;
      const completed = events?.findLast(event => event.kind === "pipeline" && event.event.type === "pipeline.completed");
      if (completed?.kind !== "pipeline" || completed.event.type !== "pipeline.completed" ||
          typeof completed.event.output !== "object" || completed.event.output === null || !("final_video" in completed.event.output)) continue;
      const final = artifactRefSchema.safeParse(completed.event.output.final_video);
      if (!final.success || final.data.kind !== "video" || final.data.task_id !== taskId ||
          !operation.outcome.artifacts.some(artifact => matches(artifact, final.data)) ||
          !archived.artifacts.some(artifact => artifact.kind === "video" && matches(artifact.content, final.data))) continue;
      const work = { id: archived.id, revision: archived.revision, digest: productionDigest(archived) };
      if (pinned && !matches(pinned.work, work)) continue;
      return { episode_id: episodeId, task_id: taskId, task_session_id: original.task_session_id,
        work, document: archived, final_video: final.data, recipe, original, producer };
    }
    return undefined;
  }
}

export function seriesIterationAudioCues({document, task_id, work}: SeriesIterationBaseline,
    target: OutputSpecV1 = document.brief.output): SeriesAudioCue[] {
  const from=document.brief.output.fps, to=target.fps;
  const numerator=BigInt(to.numerator)*BigInt(from.denominator), denominator=BigInt(from.numerator)*BigInt(to.denominator);
  const frame=(value:number)=>Number((BigInt(value)*numerator+denominator/2n)/denominator);
  const sourceFrame=(value:number)=>Number(BigInt(value)*numerator/denominator);
  return document.audio_tracks.flatMap((track): SeriesAudioCue[] => {
      const role=track.role;
      if (role !== "music" && role !== "effect") return [];
      return track.clips.flatMap(clip => {
        const start_frame=frame(clip.start_frame);
        const source_in_frame=sourceFrame(clip.source_in_frame);
        const duration_frames=Math.min(frame(clip.start_frame+clip.duration_frames)-start_frame,target.duration_frames-start_frame,
          sourceFrame(clip.source_in_frame+clip.duration_frames)-source_in_frame);
        if(duration_frames<=0||!Number.isSafeInteger(source_in_frame+duration_frames)||clip.gain<=0||!document.artifacts.some(artifact=>
          artifact.kind==="audio"&&artifact.id===clip.artifact.id&&artifact.revision===clip.artifact.revision))return [];
        const fade_in_frames=Math.min(frame(clip.fade_in_frames??0),duration_frames);
        const fade_out_frames=Math.min(frame(clip.fade_out_frames??0),duration_frames-fade_in_frames);
        return [{id:productionDigest([track.id,clip.id]).slice(0,32),role,description:track.id,
          start_frame,duration_frames,source_in_frame,gain:clip.gain,
          ...(clip.fade_in_frames===undefined?{}:{fade_in_frames}),
          ...(clip.fade_out_frames===undefined?{}:{fade_out_frames}),
          source:{...clip.artifact,episode_version:{task_id,work}}}];
      });
    }).slice(0,seriesAudioCueLimit);
}

export function seriesIterationPlanningFacts(baselines: readonly SeriesIterationBaseline[]) {
  return baselines.map(baseline => {
    const {episode_id, task_id, task_session_id, work, document, final_video, recipe} = baseline;
    const {title, language, output} = document.brief;
    const maximumItems = Math.max(1, Math.floor(40 / baselines.length));
    const audio_cues = seriesIterationAudioCues(baseline);
    const detailedShots = document.shots.slice(0,maximumItems).map(({id, intent, duration_frames, overlays, caption, caption_timing, dialogue_captions}) => ({
      id, duration_frames,
      ...(intent.length <= 384 ? {intent} : {}),
      ...(overlays?.length ? {overlays} : {}),
      ...(caption !== undefined && caption.length <= 384 ? {caption, ...(caption_timing ? {caption_timing} : {})} : {}),
      ...(dialogue_captions?.cues.length ? {dialogue_captions:dialogue_captions.cues.slice(0,2)} : {}),
    }));
    const material = {
      episode_id, task_id, task_session_id, work, final_video,
      brief: {title:title.slice(0,128), language:language.slice(0,32), output},
      shots: detailedShots,
      ...(recipe.presentation ? {presentation:recipe.presentation} : {}),
      ...(document.delivery_fps ? {delivery_fps:document.delivery_fps} : {}),
      audio_cues: audio_cues.slice(0,maximumItems),
    };
    const complete = document.shots.length === detailedShots.length && audio_cues.length === material.audio_cues.length;
    if (preflightSafeJsonValue(material,{maxArrayItems:128,maxDepth:16,maxObjectKeys:32,maxStringBytes:1024,
      maxNodes:Math.floor(640/baselines.length),maxSerializedBytes:Math.floor(16_384/baselines.length)}).ok)
      return {...material,...(!complete ? {details_truncated:true} : {})};
    return {...material, shots:[], audio_cues:[], details_truncated:true};
  });
}
