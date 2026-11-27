import { expect, it } from "vitest";
import { creationAdmissionAuthorization, creationAdmissionIdentity, type CreationAdmissionV2 } from "@onepix/agent-contracts";
import { seriesChildIdentity, type CreationStateV2 } from "@onepix/application";
import { videoCreationDocumentSchema, type ArtifactRef, type TaskSessionV1 } from "@onepix/domain";
import { seriesProductionFixture } from "../../../../packages/application/test/series-production-fixture.js";
import { NativeSeriesIterationBaseline, seriesIterationAudioCues, seriesIterationPlanningFacts } from "../../../../packages/node-engine/src/internal/utility/series/iteration-baseline.js";
import type { NativeSeriesHost } from "../../../../packages/node-engine/src/internal/utility/series/host.js";
import { NativeSeriesSourceAuthority } from "../../../../packages/node-engine/src/internal/utility/series/source-authority.js";
import { seriesAudioCueTrack } from "../../../../packages/node-engine/src/internal/utility/series/audio-cue-track.js";
import { productionDigest } from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";

it("selects the latest completed child edit, keeps earlier siblings, and skips failed drafts", async () => {
  const { input } = await seriesProductionFixture(["E1", "E2"]);
  const parentId = `task_session_${"p".repeat(26)}`;
  const projectId = input.manifest.project_id;
  const oldRootId = "task_old_series", latestRootId = "task_latest_series";
  const seriesDocument = { schema_version: 2, work_kind: "series", id: "series", revision: 3, artifacts: [], series: {
    delivery: { schema_version: 1, task_id: oldRootId, id: `res_${"d".repeat(26)}`, digest: "d".repeat(64) },
  }};
  const root = (task_id: string, requested_episode_ids: string[]): CreationAdmissionV2 => ({
    task_id, task_session_id: parentId, operation_id: task_id, scope: "project", project_id: projectId,
    document: seriesDocument, identity_digest: productionDigest(task_id),
    request: { pipeline_id: "series-production", input: { ...input, requested_episode_ids,
      scripts: input.scripts.filter(row => requested_episode_ids.includes(row.context.outline.episode_id)),
      episodes: input.episodes.filter(row => requested_episode_ids.includes(row.episode_id)) } },
  } as unknown as CreationAdmissionV2);
  const oldRoot = root(oldRootId, ["E1", "E2"]), latestRoot = root(latestRootId, ["E1"]);
  const admissions = new Map([[oldRootId, oldRoot], [latestRootId, latestRoot]]);
  const states = new Map<string, CreationStateV2>();
  const metadata = new Map<string, TaskSessionV1>();
  const archived = new Map<string, unknown>();
  const outputs = new Map<string, ArtifactRef>();
  const parent = { task_session_id: parentId, project_id: projectId,
    run_task_ids: [oldRootId, latestRootId] } as TaskSessionV1;
  metadata.set(parentId, parent);
  const parentState = { document: seriesDocument, session: { task_session_id: parentId, scope: "project", project_id: projectId },
    operations: [oldRoot, latestRoot].map(value => ({id: value.operation_id, status: "succeeded", provider_receipt: value.task_id})) } as unknown as CreationStateV2;
  states.set(parentId, parentState);
  const attach = async (owner: CreationAdmissionV2, episodeId: string, suffix: string, failed = false) => {
    const node_id = `episode_${productionDigest(episodeId).slice(0,40)}`;
    const derived = await seriesChildIdentity(owner.identity_digest, node_id);
    const taskId = `task_edited_${suffix}`;
    const work = videoCreationDocumentSchema.parse({schema_version: 2, id: derived.work_id, revision: 2, work_kind: "video",
      brief: {title: suffix, objective: "Current cut", language: "en", output: input.episodes[0]!.recipe.output},
      resource_bindings: [], shots: [], timeline: {clips: []},
      audio_tracks: [{id: "music", role: "music", locked: false, clips: [{id: "track", artifact: {id: "tune", revision: 0},
        start_frame: 0, duration_frames: 30, source_in_frame: 0, gain: 0.5}]}],
      artifacts: [
        {id: "tune", revision: 0, kind: "audio", digest: "a".repeat(64), dependencies: [],
          content: {schema_version: 1, kind: "audio", id: `art_${"a".repeat(26)}`, task_id: taskId, digest: "a".repeat(64)}},
        {id: "final", revision: 0, kind: "video", digest: "b".repeat(64), dependencies: [],
          content: {schema_version: 1, kind: "video", id: `art_${"b".repeat(26)}`, task_id: taskId, digest: "b".repeat(64)}},
      ],
    });
    const child = {task_id: derived.task_id, task_session_id: derived.task_session_id, operation_id: derived.operation_id,
      scope: "project", project_id: projectId, source: {kind: "series_child"},
      document: {...work, audio_tracks:[], artifacts:[]}, request: {pipeline_id: "short-drama"},
      series_parent: {task_id: owner.task_id, node_id, operation_id: owner.operation_id, identity_digest: owner.identity_digest},
    } as unknown as CreationAdmissionV2;
    const request = {pipeline_id: "creation.compose", pipeline_version: "1.0.0", input: {}};
    const candidate = {task_id: taskId, task_session_id: derived.task_session_id, operation_id: `compose_${suffix}`,
      scope: "project", project_id: projectId, source: {kind: "direct"}, document: work, request, input_digest: productionDigest(request),
      budget: {max_calls: null, max_cost_microunits: 0},
    } as unknown as CreationAdmissionV2;
    candidate.identity_digest = productionDigest(creationAdmissionIdentity(candidate));
    const final = work.artifacts.find(row => row.kind === "video")!.content as ArtifactRef;
    outputs.set(taskId, final);
    metadata.set(derived.task_session_id, {task_session_id: derived.task_session_id, project_id: projectId,
      run_task_ids: [derived.task_id, taskId]} as TaskSessionV1);
    admissions.set(derived.task_id, child);
    admissions.set(taskId, candidate);
    states.set(derived.task_session_id, {document: {...work, revision: 3, brief: {...work.brief, title: "Unsaved draft"}},
      session: {task_session_id: derived.task_session_id, scope: "project", project_id: projectId},
      receipts: [{operation_id: `adopt_${productionDigest(candidate.operation_id)}`, document_revision: 2, current_stage: "final"}],
      operations: [{provider_id: "desktop_pipeline", id: candidate.operation_id, status: failed ? "failed" : "succeeded",
        capability: "creation.compose", provider_receipt: taskId, input_digest: candidate.input_digest, document_revision: 2,
        authorization: creationAdmissionAuthorization(candidate),
        outcome: {status: failed ? "failed" : "succeeded", provider_receipt: taskId, artifacts: [final]}}],
    } as unknown as CreationStateV2);
    archived.set(derived.task_session_id, work);
    return {...derived, node_id};
  };
  await attach(oldRoot, "E1", "old_first");
  const sibling = await attach(oldRoot, "E2", "old_second");
  const latest = await attach(latestRoot, "E1", "latest_first");
  let siblingUnavailable = false;
  const host = {
    options: {entry: () => ({originalAdmission: async (id: string) => admissions.get(id),
      sessions: {get: async (id: string) => {
        if (siblingUnavailable && id === sibling.task_session_id) throw Error("sibling infrastructure unavailable");
        return states.get(id);
      }, store: {getDocument: async (id: string) => archived.get(id)}},
      dependencies: {metadata: {get: async (id: string) => metadata.get(id)},
        tasks: {loadRun: async (id: string) => {
          const admission = admissions.get(id);
          return {task_id: id, status: "completed", pipeline_id: "creation.compose", pipeline_version: "1.0.0",
            origin: {kind: "creation", operation_id: admission?.operation_id, task_session_id: admission?.task_session_id}};
        }},
        events: {read: async (id: string) => [{kind: "pipeline", event: {type: "pipeline.completed", output: {final_video: outputs.get(id)}}}]},
      },
    })},
    authorize: async () => undefined,
    authority: {resolve: async (child: CreationAdmissionV2) => admissions.get(child.series_parent!.task_id)},
  } as unknown as NativeSeriesHost;
  const owner = new NativeSeriesIterationBaseline({host});
  const signal = new AbortController().signal;
  const current = await owner.read(parent, parentState, signal);
  expect(current.map(row => [row.episode_id, row.task_id, row.task_session_id, row.document.brief.title])).toMatchObject([
    ["E1", "task_edited_latest_first", latest.task_session_id, "latest_first"],
    ["E2", "task_edited_old_second", expect.any(String), "old_second"],
  ]);
  expect(seriesIterationPlanningFacts(current)[0]).toMatchObject({episode_id: "E1", work: {revision: 2},
    audio_cues: [{role: "music", start_frame: 0, gain: 0.5, source: {id: "tune", revision: 0}}]});

  const cue = seriesIterationPlanningFacts(current)[0]!.audio_cues[0]!;
  const nextRoot = root("task_next_series", ["E1"]);
  (nextRoot.request as unknown as {input: typeof input}).input.episodes = [{...input.episodes[0]!, audio_cues:[cue]}];
  const nextChild = {...current[0]!.original, series_parent:{...current[0]!.original.series_parent!,task_id:nextRoot.task_id},
    document:{...current[0]!.document,audio_tracks:[seriesAudioCueTrack({...cue,source:cue.source!})]}};
  admissions.set(nextRoot.task_id,nextRoot);
  parent.run_task_ids.push(nextRoot.task_id);
  const sources = new NativeSeriesSourceAuthority({root:"",authority:host.authority,iteration:owner,
    authorizeRoot:async()=>undefined,plans:{readJson:async()=>({})}});
  const track=seriesAudioCueTrack({...cue,source:cue.source!});
  await expect(sources.audioOwner(nextChild,cue.source!,{role:"audio",audio_role:"music",track_id:track.id,clip_id:track.id},signal))
    .resolves.toEqual(current[0]!.producer);
  const withoutAudio = new NativeSeriesSourceAuthority({root:"",authority:host.authority,iteration:owner,
    authorizeRoot:async()=>undefined,plans:{readJson:async()=>({})},composition:()=>({
      sourceAuthority:{
        originalSourceSelection:async (operation:string,original:unknown,target:unknown)=>({
          parent_operation_id:operation,admission_digest:productionDigest(current[0]!.producer),original,target,
          artifact:current[0]!.producer.document.artifacts.find(row=>row.id===cue.source!.id && row.kind!=="text")!.content,
        }),
        readOriginalSource:async()=>{throw Error("composition_artifact_record_mismatch");},
      },
    } as never)});
  await expect(withoutAudio.canMaterializeAudio(nextRoot,"E1",cue,signal)).resolves.toBe(false);
  const stale={...cue,source:{...cue.source!,episode_version:{task_id:"task_edited_old_second",work:current[1]!.work}}};
  await expect(owner.readPinnedAudio(nextRoot,"E1",stale,signal)).resolves.toBeUndefined();
  const oldOutput=current[0]!.document.brief.output;
  const faster={...oldOutput,fps:{numerator:oldOutput.fps.numerator*2,denominator:oldOutput.fps.denominator}};
  expect(seriesIterationAudioCues(current[0]!,faster)[0]?.duration_frames).toBe(60);
  expect(seriesIterationAudioCues(current[0]!,{...faster,duration_frames:45})[0]?.duration_frames).toBe(45);

  states.get(latest.task_session_id)!.operations[0]!.status = "failed";
  expect((await owner.read(parent, parentState, signal)).map(row => row.task_id)).toEqual(["task_edited_old_first", "task_edited_old_second"]);
  siblingUnavailable = true;
  await expect(owner.read(parent, parentState, signal, latest.node_id)).resolves.toMatchObject([{task_id: "task_edited_old_first"}]);
});
