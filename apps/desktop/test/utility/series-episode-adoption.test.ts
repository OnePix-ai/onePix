import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { deriveSeriesDelivery, seriesEpisodeDeliverySchema, type SeriesDeliveryV1 } from "@onepix/application";
import { resourceRefSchema, videoCreationDocumentSchema } from "@onepix/domain";
import { seriesProductionFixture } from "../../../../packages/application/test/series-production-fixture.js";
import { NativeSeriesEpisodeAdoption } from "../../../../packages/node-engine/src/internal/utility/series/episode-adoption.js";
import type { NativeSeriesHost } from "../../../../packages/node-engine/src/internal/utility/series/host.js";
import { productionDigest } from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";

const rootTask = "task_series_adoption_root";
const originalTask = "task_original_episode";
const outputTask = "task_recomposed_episode";
const rootId = `task_session_${"r".repeat(26)}`;
const childId = `task_session_${"c".repeat(26)}`;
const now = "2026-10-21T00:00:00.000Z";
const ref = (task_id: string, digest = "a".repeat(64)) => resourceRefSchema.parse({schema_version: 1, task_id,
  id: `res_${digest.slice(0,26)}`, digest});
const artifact = (task_id: string, kind: "video" | "image", ch: string) => ({schema_version: 1 as const, task_id,
  id: `art_${ch.repeat(26)}`, digest: ch.repeat(64), kind});

function delivered(episode_id: string, task_id: string): SeriesDeliveryV1["episodes"][number] {
  return seriesEpisodeDeliverySchema.parse({episode_id, node_id: `episode_${episode_id}`, task_id, status: "succeeded",
    output: {final_video: artifact(task_id, "video", "b"), thumbnail: artifact(task_id, "image", "c"), publication: ref(task_id),
      assessment: ref(task_id), project_publication: ref(task_id)}});
}

const audioStates = ["none", "missing", "repaired", "wrong_timing", "inherited"] as const;
it.each([
  ...audioStates.flatMap(audio => [{audio, mode: "existing" as const}, {audio, mode: "automatic" as const}]),
  {audio: "none" as const, mode: "pending proposal" as const},
  {audio: "none" as const, mode: "replacement generation" as const},
  {audio: "none" as const, mode: "replacement subset" as const},
  {audio: "none" as const, mode: "replacement after failed delivery" as const},
  {audio: "none" as const, mode: "concurrent siblings" as const},
])("adopts an episode in $mode mode with audio state $audio", async ({audio, mode}) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "series-episode-adoption-")));
  try {
    const {input} = await seriesProductionFixture();
    const project_id = input.manifest.project_id;
    const parentRef = ref(rootTask);
    const episodes = [delivered("E1", originalTask), delivered("E2", "task_episode_two"), delivered("E3", "task_episode_three")];
    const failedEarlier = mode === "replacement after failed delivery";
    const retainedPrevious = mode === "replacement generation" || mode === "replacement subset" || failedEarlier;
    const requested = mode === "replacement subset" ? ["E1"] : ["E1", "E2", "E3"];
    const audioSource = { id: "new_music", revision: 0 };
    const audioGap = { cue_id: "music", role: "music" as const, reason: "source_required" as const };
    if (audio !== "none") {
      input.episodes[0]!.audio_cues = [{ id: "music", role: "music", description: "Background soundtrack", start_frame: 0, duration_frames: 30,
        ...(audio === "inherited" ? {source: {...audioSource, episode_version: {
          task_id: "task_retained_edition", work: {id: "original_work", revision: 1, digest: "5".repeat(64)},
        }}} : {}),
      }];
      episodes[0]!.audio_gaps = [audioGap];
    }
    const original = await deriveSeriesDelivery({schema_version: 1, task_id: rootTask, series_id: input.series_id,
      requested_episode_ids: requested, journal: ref(rootTask), episodes: episodes.filter(episode => requested.includes(episode.episode_id)), manifest: ref(rootTask), shared_assets: [],
      root_publication: {status: "published", receipt: ref(rootTask)}, product_acceptance: "passed"});
    const rootDoc = {id: "series_work", revision: 5, work_kind: "series", artifacts: [], series: {delivery: parentRef}};
    const root = {task_id: rootTask, task_session_id: rootId, operation_id: "root_run", identity_digest: "1".repeat(64), project_id,
      document: rootDoc, request: {pipeline_id: "series-production", input}};
    const priorTask = "task_earlier_series";
    const priorRef = ref(priorTask, "0".repeat(64));
    const earlierEpisodes = [delivered("E1", "task_earlier_episode"), ...episodes.slice(1)].map(episode => {
      if (!failedEarlier) return episode;
      const {output: _output, ...failed} = episode;
      return {...failed, status: "failed" as const, reason: "Earlier generation failed"};
    });
    const earlier = await deriveSeriesDelivery({schema_version: 1, task_id: priorTask, series_id: input.series_id,
      requested_episode_ids: ["E1", "E2", "E3"], journal: ref(priorTask), episodes: earlierEpisodes,
      manifest: ref(priorTask), shared_assets: [], root_publication: {status: "published", receipt: ref(priorTask)}, product_acceptance: "passed"});
    const prior = {...root, task_id: priorTask, operation_id: "earlier_run", identity_digest: "2".repeat(64),
      document: {...rootDoc, revision: 3, series: {} as typeof rootDoc.series}, request: {...root.request, input: structuredClone(input)}};
    if (retainedPrevious) {
      root.document = {...rootDoc, revision: 4, series: {delivery: priorRef}};
      Object.assign(input, {retain_previous_delivery: true});
    }
    if (mode === "replacement subset") {
      input.requested_episode_ids = requested;
      input.episodes = input.episodes.filter(row => requested.includes(row.episode_id));
      input.scripts = input.scripts.filter(row => requested.includes(row.context.outline.episode_id));
      input.dependencies = input.dependencies?.filter(row => requested.includes(row.from) && requested.includes(row.to));
    }
    const hasAudio = audio === "repaired" || audio === "wrong_timing" || audio === "inherited";
    const trackId = audio === "inherited" ? "series_audio_music" : "music";
    const doc = videoCreationDocumentSchema.parse({schema_version: 2, id: "original_work", revision: 2, work_kind: "video",
      brief: {title: "Race", objective: "Run to the finish", language: "en", output: input.episodes[0]!.recipe.output},
      resource_bindings: [], shots: [], timeline: {clips: []},
      artifacts: hasAudio ? [{...audioSource, kind: "audio", digest: "f".repeat(64), dependencies: [],
        content: {schema_version: 1, kind: "audio", id: `art_${"f".repeat(26)}`, task_id: outputTask, digest: "f".repeat(64)}}] : [],
      audio_tracks: hasAudio ? [{id: trackId, role: "music", locked: false, clips: [{id: audio === "inherited" ? trackId : "music_clip", artifact: audioSource,
        start_frame: audio === "wrong_timing" ? 1 : 0, duration_frames: 30, source_in_frame: 0, gain: 1}]}] : [],
    });
    const node = {id: "episode_E1", episode_id: "E1", pipeline_id: "short-drama", input_snapshot: ref(rootTask)};
    const child = {task_id: originalTask, task_session_id: childId, operation_id: "child_run", project_id, document: doc,
      request: {pipeline_id: "short-drama"}, series_parent: {node_id: node.id, task_id: rootTask,
        operation_id: root.operation_id, identity_digest: root.identity_digest, plan: ref(rootTask)}};
    const candidate = {task_id: outputTask, task_session_id: childId, operation_id: "child_composition", project_id, document: doc,
      request: {pipeline_id: "creation.compose"}};
    const output = {schema_version: 1, task_id: outputTask, pipeline: {id: "creation.compose", version: "1.0.0"},
      final_video: artifact(outputTask, "video", "d"), thumbnail: artifact(outputTask, "image", "e"), receipt_ref: ref(outputTask),
      work: {id: doc.id, revision: doc.revision, digest: productionDigest(doc)},
      variant: {id: "final_preview", revision: 1, purpose: "export", policy_version: "media-v1"}, probe: {
        format: {duration: 4.8, format_name: "mp4"}, streams: [
          ...(hasAudio ? [{codec_type: "audio", codec_name: "aac", channels: 2, sample_rate: 48000}] : []),
          {codec_type: "video", codec_name: "h264", width: 720, height: 1280}],
      }, evidence: {}};
    const subject = {kind: "video", output: output.final_video, render_input_digest: "c".repeat(64)};
    const subjectDigest = productionDigest(subject);
    const acceptance = {current: true, subject_digest: subjectDigest, assessment: {task_session_id: childId, work: {id: doc.id}, subject,
      quality: {origin: {operation_id: candidate.operation_id, admission_digest: productionDigest(candidate), receipt: output.receipt_ref}},
      deterministic: {status: "not-assessed"},
      human: {status: "pass", subject_digest: subjectDigest, record: {task_session_id: childId, event_id: "human_pass", digest: "e".repeat(64)}}}};
    let approved = true;
    const rootState = {revision: 7, document: rootDoc, session: {scope: "project", project_id, phase: "completed"},
      operations: [{id: root.operation_id, capability: "series-production", status: "succeeded"}]};
    const childState = {revision: 3, document: doc, session: {scope: "project", project_id, phase: "completed"},
      operations: [{id: candidate.operation_id, status: "succeeded", outcome: {status: "succeeded", artifacts: [output.final_video]}}]};
    const secondId = `task_session_${"s".repeat(26)}`;
    const secondOriginal = episodes[1]!.task_id;
    const secondTask = "task_recomposed_second_episode";
    const secondDocument = {...doc, id: "second_work"};
    const secondNode = {...node, id: "episode_E2", episode_id: "E2"};
    const secondChild = {...child, task_id: secondOriginal, task_session_id: secondId, document: secondDocument,
      series_parent: {...child.series_parent, node_id: secondNode.id}};
    const secondCandidate = {...candidate, task_id: secondTask, task_session_id: secondId, document: secondDocument};
    const secondOutput = {...output, task_id: secondTask, final_video: artifact(secondTask, "video", "d"),
      thumbnail: artifact(secondTask, "image", "e"), receipt_ref: ref(secondTask),
      work: {id: secondDocument.id, revision: secondDocument.revision, digest: productionDigest(secondDocument)}};
    const secondSubject = {...subject, output: secondOutput.final_video};
    const secondDigest = productionDigest(secondSubject);
    const secondAcceptance = {...acceptance, subject_digest: secondDigest, assessment: {...acceptance.assessment,
      task_session_id: secondId, work: {id: secondDocument.id}, subject: secondSubject,
      quality: {origin: {operation_id: secondCandidate.operation_id, admission_digest: productionDigest(secondCandidate), receipt: secondOutput.receipt_ref}},
      human: {...acceptance.assessment.human, subject_digest: secondDigest,
        record: {...acceptance.assessment.human.record, task_session_id: secondId}}}};
    const secondState = {...childState, document: secondDocument, operations: [{...childState.operations[0]!,
      outcome: {status: "succeeded", artifacts: [secondOutput.final_video]}}]};
    const resources = new Map([[parentRef.digest, original as unknown], [priorRef.digest, earlier]]);
    let interruptSelection = false;
    let firstSelectionWrites = 0;
    let allowWrites: () => void = () => undefined;
    const parallelWrites = new Promise<void>(resolve => { allowWrites = resolve; });
    const host = {
      options: {root: directory, projects: {get: async () => ({root_identity: "same_root"})},
        resources: {putJson: async (taskId: string, value: unknown, _signal: AbortSignal, check: () => Promise<void>) => {
          await check();
          if (interruptSelection && taskId === rootTask) throw Error("interrupted_selection_write");
          if (mode === "concurrent siblings" && taskId === rootTask && firstSelectionWrites < 2) {
            if (++firstSelectionWrites === 2) allowWrites();
            await parallelWrites;
          }
          const digest = productionDigest(value); resources.set(digest, value); return ref(taskId, digest);
        }},
        intents: {load: async (task_id: string) => ({task_id, state: "committed", project_id, expected_root_identity: "same_root"})},
        entry: () => ({
          originalAdmission: async (id: string) => id === rootTask ? root : id === priorTask ? prior :
            id === outputTask ? candidate : id === secondTask ? secondCandidate : child,
          recoveryAdmission: () => undefined,
          lookup: async () => ({status: "succeeded"}),
          sessions: {get: async (id: string) => id === rootId ? rootState : id === childId ? childState : id === secondId ? secondState : undefined},
          admissions: {getForTask: async (id: string) => id === secondOriginal ? secondChild : child, get: async () => root},
          dependencies: {clock: {now: () => new Date(now)}, metadata: {get: async (id: string) => id === rootId
            ? {project_id, run_task_ids: retainedPrevious ? [priorTask, rootTask] : [rootTask]} :
            {project_id, run_task_ids: id === secondId ? [secondOriginal, secondTask] : [originalTask, outputTask]}},
            events: {read: async (id: string) => [{kind: "pipeline", event: {type: "pipeline.completed", output: id === secondTask ? secondOutput : output}}]},
            assessments: {current: async (id: string) => approved ? id === secondId ? secondAcceptance : acceptance : undefined}},
        }),
      },
      authorize: async () => undefined,
      json: async (value: {digest: string}) => resources.get(value.digest),
      authority: {resolve: async () => root}, plans: () => ({readOriginal: async () => ({value: {nodes: [node, secondNode]}})}),
    } as unknown as NativeSeriesHost;
    const service = new NativeSeriesEpisodeAdoption({host});
    const signal = new AbortController().signal;
    if (mode === "concurrent siblings") {
      const other = new NativeSeriesEpisodeAdoption({host});
      await expect(Promise.all([service.acceptCurrentEpisode(childId, signal), other.acceptCurrentEpisode(secondId, signal)]))
        .resolves.toEqual([rootId, rootId]);
      const selected = await service.readProjection(root as never, signal);
      expect(selected?.delivery.episodes.map(row => row.task_id)).toEqual([outputTask, secondTask, episodes[2]!.task_id]);
      expect(resources.get(parentRef.digest)).toEqual(original);
      return;
    }
    const request = {task_session_id: childId, operation_id: "request_version", expected_revision: 3,
      document_revision: 2, candidate_task_id: outputTask, subject_digest: subjectDigest};
    expect(await service.read(childId, signal)).toMatchObject({kind: "episode", candidate: {task_id: outputTask, status: "available"}});
    expect(await service.read(childId, signal, undefined)).toMatchObject({kind: "episode"});
    const priorDelivery = retainedPrevious ? earlierEpisodes[0] : undefined;
    const expectEarlierDelivery = async () => {
      const shown = (await service.readProjection(root as never, signal))?.delivery.episodes[0];
      if (failedEarlier) {
        expect(shown).toMatchObject({episode_id: "E1", task_id: originalTask, status: "blocked"});
        expect(shown?.output).toBeUndefined();
      } else expect(shown).toEqual(priorDelivery);
    };
    if (mode !== "existing") {
      if (mode === "pending proposal") {
        await service.request(request, signal);
        expect(await service.read(childId, signal)).toMatchObject({kind: "episode", candidate: {status: "pending"}});
      }
      approved = false;
      await expect(service.acceptCurrentEpisode(childId, signal)).resolves.toBeUndefined();
      await expectEarlierDelivery();
      approved = true;
      rootState.operations[0]!.status = "running";
      await expect(service.acceptCurrentEpisode(childId, signal)).resolves.toBeUndefined();
      rootState.operations[0]!.status = "succeeded";
      rootState.operations.push({id: "later_run", capability: "series-production", status: "failed"});
      rootState.session.phase = "working";
      interruptSelection = true;
      await expect(service.acceptCurrentEpisode(childId, signal)).rejects.toThrow("interrupted_selection_write");
      await expectEarlierDelivery();
      interruptSelection = false;
      const recovering = new NativeSeriesEpisodeAdoption({host});
      await expect(recovering.acceptCurrentEpisode(childId, signal)).resolves.toBe(rootId);
      const selected = await service.readProjection(root as never, signal);
      expect(selected?.delivery.episodes[0]?.output?.final_video).toEqual(output.final_video);
      await expect(service.acceptCurrentEpisode(childId, signal)).resolves.toBe(rootId);
      expect((await service.readProjection(root as never, signal))?.selection).toEqual(selected?.selection);
    } else {
      await expect(service.request({...request, subject_digest: "f".repeat(64)}, signal)).rejects.toThrow("series_adoption_stale");
      await service.request(request, signal);
      await service.request(request, signal);
      expect(await service.readProjection(root as never, signal)).toBeUndefined();
      const pending = await service.read(rootId, signal);
      expect(pending).toMatchObject({kind: "series", pending: [{episode_id: "E1", task_id: outputTask, output_ordinal: 2}]});
      if (pending?.kind !== "series") throw Error("Missing series view");
      const confirmation = {task_session_id: rootId, operation_id: "confirm_version", expected_revision: 7, document_revision: 5,
        proposal_id: pending.pending[0]!.proposal_id};
      childState.document = {...doc, revision: 3};
      expect(await service.read(rootId, signal)).toMatchObject({kind: "series", pending: []});
      await expect(service.confirm(confirmation, signal)).rejects.toThrow("series_adoption_stale");
      childState.document = doc;
      approved = false;
      await expect(service.confirm(confirmation, signal)).rejects.toThrow("series_adoption_stale");
      approved = true;
      await service.confirm(confirmation, signal);
      await service.confirm(confirmation, signal);
    }

    // The later child draft and review do not erase the exact chosen output.
    approved = false;
    childState.document = {...doc, revision: 3};
    const reopened = new NativeSeriesEpisodeAdoption({host});
    const effective = await reopened.readProjection(root as never, signal);
    expect(effective?.delivery.episodes[0]?.output?.final_video).toEqual(output.final_video);
    const unresolved = audio === "missing" || audio === "wrong_timing";
    expect(effective?.delivery.episodes[0]?.audio_gaps).toEqual(unresolved ? [audioGap] : undefined);
    expect(effective?.delivery.status).toBe(unresolved || failedEarlier ? "partial" : "complete");
    if (failedEarlier) {
      expect(effective?.delivery.episodes.slice(1).map(row => [row.status, row.output])).toEqual([["blocked", undefined], ["blocked", undefined]]);
    } else expect(effective?.delivery.episodes.slice(1)).toEqual(episodes.slice(1));
    expect(effective?.delivery.product_acceptance).toBe("stale");
    expect(effective?.selection?.task_id).toBe(rootTask);
    expect(resources.get(parentRef.digest)).toEqual(original);
    expect(await reopened.read(rootId, signal)).toMatchObject({kind: "series", pending: []});
    await expect(reopened.protectOutputDeletion(outputTask, signal)).rejects.toThrow("series_adoption_version_retained");

    const archive = effective?.selection;
    if (!archive) throw Error("Missing original selection archive");
    resources.set(archive.digest, {...resources.get(archive.digest) as object, original_delivery: ref(rootTask, "f".repeat(64))});
    await expect(reopened.readProjection(root as never, signal)).rejects.toThrow("series_adoption_stale");
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
}, 30_000);
