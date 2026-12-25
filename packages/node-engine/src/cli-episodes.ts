import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { CreationCliRequest, CreationCliStatus } from "@onepix/agent-execution";
import { canonicalCreationValue, imageToVideoInputSchema } from "@onepix/application";
import {
  episodeDraftSchema, episodePipelineSchema, type EpisodeAdmission, type EpisodeManifest,
} from "@onepix/application/batch";
import { pipelineRequestSchema, type ArtifactRef, type ResourceRef } from "@onepix/domain";
import type { FsAgentBatchAdmissionStore } from "@onepix/persistence";

type Request = Extract<CreationCliRequest, {command:"preflight"}>["input"];
type Query = Extract<CreationCliRequest, {command:"episode-status"}>["input"];
type Binding = EpisodeAdmission["shots"][number];
type Shot = EpisodeManifest["episodes"][number]["shots"][number];
type Key = Pick<Binding, "episode_id"|"shot_id">;
type Issue = {code:string; path?:readonly (string|number)[]; detail?:string} & Partial<Key>;
type Observation = {
  status:CreationCliStatus; next_action:string; task_session_id?:string;
  execution_owner?:"busy"|"free"|"unknown";
  recovery_scope?:"publication_only";
};
type ShotProgress = Observation & {
  lookup?:{schema_version:1;task_id:string};
  dispatch_state?:"accepted"|"not_dispatched"|"unknown";
  reason?:"dependency_incomplete"|"original_request_required";
  preflight_digest?:string;
};
type Row = Binding & {state:string; resolution?:string; duration?:number; model_id?:string; provider_id?:string};

export interface DirectEpisodePorts {
  readonly store: Pick<FsAgentBatchAdmissionStore, "getEpisodes"|"listEpisodes"> & {
    saveEpisodes(value:EpisodeAdmission, signal:AbortSignal):Promise<void>;
  };
  snapshotId(): string;
  assertWorkspace(project:string, batch:string):Promise<boolean>;
  verifyLocked(resource:ResourceRef | ArtifactRef, project:string, signal:AbortSignal):Promise<boolean>;
  check(child:Request, signal:AbortSignal):Promise<readonly Issue[]>;
  existing(child:Request):Promise<false|"same"|"conflict">;
  observe(id:string, signal:AbortSignal, project:string, inputDigest:string):Promise<Observation|undefined>;
  recoverPublication?(id:string, session:string, scope:{project_id:string; snapshot_id:string; input_digest:string}, signal:AbortSignal):Promise<void>;
  dispatch(child:Request, snapshot:string, signal:AbortSignal):Promise<void>;
}

const hash = (value:unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
export const episodeInputDigest = (input:Request["input"]) => hash(input);
const key = (row:Key) => row.episode_id + "/" + row.shot_id;
const statusLookup = (task_id:string) => ({schema_version:1 as const,task_id});
function nextShotAction(shots:readonly ShotProgress[]) {
  const outstanding = shots.filter(row => row.status !== "completed");
  const first = outstanding[0];
  if (first?.lookup && outstanding.length === 1) return {next_action:first.next_action,lookup:first.lookup};
  return {next_action:"inspect_shots"};
}
const conflict = (code:string):never => { throw Object.assign(Error(code), {code}); };
export const isEpisodeRequest = (request:Request) => episodePipelineSchema.safeParse(request.input.pipeline_id).success;

function validateScope(manifest:EpisodeManifest, pipeline:string) {
  const selected = new Set(manifest.requested_episode_ids);
  const episodes = new Map(manifest.episodes.map(row => [row.episode_id,row.shots]));
  if (episodes.size !== manifest.episodes.length || selected.size !== manifest.requested_episode_ids.length ||
      pipeline === "short-drama" && selected.size !== 1) return;
  const ordered: (Shot & Key)[] = [];
  const seen = new Set<string>();
  for (const episode_id of selected) {
    const shots = episodes.get(episode_id);
    if (!shots) return;
    for (const shot of shots) {
      const row = {...shot,episode_id};
      // Dependencies are explicit and must precede their consumers in the approved scope.
      if (seen.has(key(row)) || shot.depends_on.some(dep => !seen.has(key(dep))) || ordered.length >= 512) return;
      seen.add(key(row));
      ordered.push(row);
    }
  }
  return ordered;
}

export function createDirectEpisodes(ports:DirectEpisodePorts) {
  async function prepare(request:Request, signal:AbortSignal) {
    signal.throwIfAborted();
    const {task_id:batch_id,workspace,input} = request;
    const {project_id} = workspace;
    const issues:Issue[] = [];
    const shots:Row[] = [];
    const inputs = new Map<string,Request>();
    const estimate = () => shots.filter(row => row.state === "generate").length;
    function finish(admission?:EpisodeAdmission, policy?:EpisodeManifest, prior?:EpisodeAdmission) {
      const ready = !!admission;
      return {admission, inputs, policy, prior, result:{
        status: ready ? "ready" as const : "failed" as const,
        value:{schema_version:1,task_id:batch_id,pipeline_id:input.pipeline_id,pipeline_version:input.pipeline_version,
          ready, issues, shots, estimated_new_video_calls:estimate(), estimated_planning_calls:0,
          estimated_cost:estimate() ? {kind:"unknown"} : {kind:"known",microunits:0},
          requires_composition:shots.length > 0,
          review_seams:shots.flatMap(({episode_id,shot_id},i) => {
            const previous = shots[i-1];
            return previous?.episode_id === episode_id ? [{episode_id,left:previous.shot_id,right:shot_id}] : [];
          }),
          ...(admission && {preflight_digest:admission.preflight_digest, snapshot_id:admission.snapshot_id}),
        },
      }};
    }
    const parsed = episodeDraftSchema.safeParse(input.input);
    const pipeline = episodePipelineSchema.safeParse(input.pipeline_id);
    if (!pipeline.success || input.pipeline_version !== "1.0.0" || !parsed.success) {
      if (!parsed.success) {
        for (const issue of parsed.error.issues.slice(0,24)) {
          issues.push({code:"INVALID_PIPELINE_INPUT",path:["input","input",...issue.path.filter((part):part is string|number =>
            typeof part === "number" || typeof part === "string" && /^[a-z_]{1,48}$/u.test(part))]});
        }
      } else issues.push({code:"UNSUPPORTED_PIPELINE"});
      return finish();
    }
    const {preflight_digest:approved, replay_batch_id, ...manifest} = parsed.data;
    const ordered = validateScope(manifest,pipeline.data);
    if (!ordered) { issues.push({code:"INVALID_EPISODE_SCOPE_OR_DEPENDENCY"}); return finish(); }
    if (!project_id || workspace.output_policy !== "project" || request.task_session_id || request.creation_authorization ||
        !await ports.assertWorkspace(project_id,batch_id)) {
      issues.push({code:"WORKSPACE_UNAVAILABLE",path:["workspace"]});
      return finish();
    }
    const request_digest = hash({batch_id,workspace,pipeline_id:pipeline.data,manifest});
    const prior = await ports.store.getEpisodes(batch_id);
    if (replay_batch_id !== undefined) {
      if (replay_batch_id !== batch_id || !prior) conflict("IDENTITY_CONFLICT");
      if (prior?.preflight_digest !== approved) conflict("REVISION_CONFLICT");
    }
    if (prior && prior.request_digest !== request_digest) conflict("IDENTITY_CONFLICT");
    const snapshot_id = ports.snapshotId();
    if (prior && prior.snapshot_id !== snapshot_id) conflict("REVISION_CONFLICT");
    const bindings:Binding[] = [];
    const blocked = new Set<string>();
    for (const row of ordered) {
      signal.throwIfAborted();
      const {episode_id,shot_id,take_id,depends_on,source} = row;
      const task_id = source.kind === "locked" ? source.resource.task_id :
        "task_" + hash([project_id,manifest.series_id,episode_id,shot_id,take_id]).slice(0,26);
      const priorBinding = prior?.shots[bindings.length];
      const videoCheck = source.kind === "generate" && source.video ? imageToVideoInputSchema.safeParse(source.video) : undefined;
      const video = videoCheck?.data;
      const problem = (issue:Issue) => { issues.push({...issue,episode_id,shot_id}); blocked.add(key(row)); };
      let state:Binding["action"] = source.kind;
      let input_digest: string|undefined;
      if (priorBinding?.action === "blocked") problem({code:"EXCLUDED_AT_PREFLIGHT"});
      else if (task_id === batch_id) problem({code:"IDENTITY_CONFLICT"});
      else if (depends_on.some(dep => blocked.has(key(dep)))) problem({code:"DEPENDENCY_UNAVAILABLE"});
      else if (source.kind === "locked") {
        if (!await ports.verifyLocked(source.resource,project_id,signal)) problem({code:"LOCKED_SOURCE_UNAVAILABLE"});
      } else if (!source.video) problem({code:"VIDEO_INPUT_REQUIRED"});
      else if (!video) {
        for (const issue of videoCheck?.error?.issues.slice(0,8) ?? []) {
          problem({code:"INVALID_PIPELINE_INPUT",path:["source","video",...issue.path.filter((part):part is number|string =>
            typeof part === "number" || typeof part === "string" && /^[a-z_]{1,48}$/u.test(part))]});
        }
      }
      else {
        const child = {task_id, workspace, input:pipelineRequestSchema.parse({
          schema_version:1, pipeline_id:"image-to-video", pipeline_version:"1.0.0", input:video,
        })};
        input_digest = episodeInputDigest(child.input);
        const existing = await ports.existing(child);
        if (existing === "conflict") problem({code:"IDENTITY_CONFLICT"});
        else if (existing === "same") state = "reuse";
        else if (priorBinding?.action === "reuse") problem({code:"ORIGINAL_ADMISSION_UNAVAILABLE"});
        else {
          for (const issue of await ports.check(child,signal)) problem(issue);
          if (!blocked.has(key(row))) inputs.set(task_id,child);
        }
      }
      if (blocked.has(key(row))) state = "blocked";
      const binding = {episode_id,shot_id,take_id,depends_on,task_id,action:state,
        ...(source.kind === "locked" && state === "locked" && {resource:source.resource})};
      shots.push({...binding,state,...(video && {
        model_id:video.selection.model_id,provider_id:video.selection.provider_id,
        ...(typeof video.parameters.resolution === "string" && {resolution:video.parameters.resolution}),
        ...(typeof video.parameters.duration === "number" && {duration:video.parameters.duration}),
      })});
      bindings.push({...binding,...(state !== "blocked" && input_digest && {input_digest})});
    }
    if (snapshot_id !== ports.snapshotId()) conflict("REVISION_CONFLICT");
    if (estimate() > manifest.max_new_video_calls) {
      issues.push({code:"VIDEO_BUDGET_EXCEEDED",path:["max_new_video_calls"]});
      return finish();
    }
    if (blocked.size && (!manifest.allow_partial || blocked.size === shots.length)) return finish();
    // Replays can shrink, but never grow, the dispatch set of an admitted batch.
    const preflight_digest = hash({request_digest,snapshot_id,bindings});
    // Preserve the original durable authorization, but use today's validation
    // for scheduling. A lost reference or unavailable route can only narrow it.
    const admission:EpisodeAdmission = prior ? { ...prior, shots: bindings } : {
      schema_version:1, kind:"direct-episodes", batch_id,project_id,pipeline_id:pipeline.data,series_id:manifest.series_id,
      request_digest,preflight_digest,snapshot_id,shots:bindings,
    };
    return finish(admission,manifest,prior);
  }

  async function observe(row:Binding, project:string, signal:AbortSignal):Promise<ShotProgress> {
    signal.throwIfAborted();
    if (row.action === "blocked") return {status:"failed",next_action:"preflight"} as const;
    if (row.action === "locked") return row.resource && row.resource.task_id === row.task_id && await ports.verifyLocked(row.resource,project,signal)
      ? {status:"completed",next_action:"reuse"} as const : {status:"failed",next_action:"restore_source"} as const;
    if (!row.input_digest) return {status:"failed",next_action:"inspect_identity"} as const;
    const observed = await ports.observe(row.task_id,signal,project,row.input_digest);
    const lookup = statusLookup(row.task_id);
    if (!observed) return row.action === "reuse"
      ? {status:"unknown",next_action:"reconcile",dispatch_state:"unknown",lookup}
      : {status:"ready",next_action:"replay_batch",dispatch_state:"not_dispatched"};
    if (observed.next_action === "inspect_identity") return observed;
    const progress:ShotProgress = {...observed,dispatch_state:"accepted",lookup};
    if (progress.status === "pending") {
      // A persisted "running" flag is insufficient after the owning process exits.
      if (progress.next_action === "resume") progress.status = "ready";
      else if (progress.next_action === "reconcile" ||
          (progress.execution_owner !== "busy" && ["wait","inspect","status"].includes(progress.next_action))) {
        progress.status = "unknown";
        progress.next_action = "reconcile";
      }
    }
    return progress;
  }

  // Keep observations scoped to a single read. A child may be waiting on a
  // different episode, so resolve dependencies before filtering the response.
  function batchProgress(batch:EpisodeAdmission, signal:AbortSignal, failed = new Set<string>()) {
    const byKey = new Map(batch.shots.map(row => [key(row),row]));
    const seen = new Map<string,ShotProgress>();
    async function read(row:Binding):Promise<ShotProgress> {
      const cached = seen.get(key(row));
      if (cached) return cached;
      const current = await observe(row,batch.project_id,signal);
      const value:ShotProgress = failed.has(row.task_id) && current.next_action === "replay_batch"
        ? {status:"unknown",next_action:"reconcile",dispatch_state:"unknown",lookup:statusLookup(row.task_id)} : current;
      seen.set(key(row),value);
      return value;
    }
    return async (row:Binding):Promise<ShotProgress> => {
      const current = await read(row);
      if (current.next_action !== "replay_batch") return current;
      const lookup = statusLookup(batch.batch_id);
      for (const dependency of row.depends_on) {
        const previous = byKey.get(key(dependency));
        const state = previous && await read(previous);
        if (state?.status !== "completed") return {...current,next_action:"status",reason:"dependency_incomplete",
          lookup:state?.lookup ?? lookup,preflight_digest:batch.preflight_digest};
      }
      return {...current,reason:"original_request_required",lookup,preflight_digest:batch.preflight_digest};
    };
  }

  function visibleRow<T extends Binding>(row:T, result:ShotProgress) {
    const {input_digest:_, resource, ...visible} = row;
    return {...visible,...(resource && row.action === "locked" && result.status === "completed" && {resource}),...result};
  }

  async function report(batch:EpisodeAdmission, signal:AbortSignal, failed = new Set<string>()) {
    const shots = [];
    const progress = batchProgress(batch,signal,failed);
    for (const row of batch.shots) shots.push(visibleRow(row,await progress(row)));
    const status = shots.every(shot => shot.status === "completed") ? "completed" as const :
      shots.some(shot => shot.status === "unknown") ? "unknown" as const :
      shots.some(shot => shot.status === "failed") ? "failed" as const :
      shots.some(shot => shot.status === "pending") ? "pending" as const : "ready" as const;
    return {status,value:{schema_version:1,task_id:batch.batch_id,project_id:batch.project_id,
      series_id:batch.series_id,preflight_digest:batch.preflight_digest,shots,
      ...(status === "completed" ? {next_action:"compose"} : nextShotAction(shots)), automatic_retry:false}};
  }

  async function start(request:Request, owned:AbortSignal, observer?:AbortSignal) {
    // Losing the CLI caller stops future scheduling, not work already admitted.
    const signal = observer ? AbortSignal.any([owned,observer]) : owned;
    const {admission,inputs,result,policy,prior} = await prepare(request,signal);
    if (!admission || !policy) return result;
    if (request.input.input.preflight_digest !== admission.preflight_digest) conflict("REVISION_CONFLICT");
    if (!prior) await ports.store.saveEpisodes(admission,signal);
    const {project_id,snapshot_id} = admission;
    const byKey = new Map(admission.shots.map(row => [key(row),row]));
    const complete = new Set<string>();
    const failed = new Set<string>();
    const pending:Binding[] = [];
    const live = new Map<string, Binding>();
    const eligible = new Set((prior ?? admission).shots.filter(row => row.action === "generate").map(row => row.task_id));
    const recovered = new Set<string>();
    const attempted = new Set<string>();
    const checkSnapshot = () => {
      if (ports.snapshotId() !== admission.snapshot_id) conflict("REVISION_CONFLICT");
    };
    const update = async (row: Binding, active:AbortSignal) => {
      let observed = await observe(row,project_id,active);
      if (policy.recover_publications && ports.recoverPublication && eligible.has(row.task_id) &&
          !recovered.has(row.task_id) && row.input_digest && observed.task_session_id &&
          observed.status === "failed" && observed.next_action === "resume" &&
          observed.execution_owner === "free" && observed.recovery_scope === "publication_only") {
        checkSnapshot();
        recovered.add(row.task_id);
        try {
          await ports.recoverPublication(row.task_id,observed.task_session_id,
            {project_id,snapshot_id,input_digest:row.input_digest},active);
        } catch {
          // Recovery is local-only. Re-read the original before unblocking any dependent.
          active.throwIfAborted();
        }
        observed = await observe(row,project_id,active);
      }
      if (observed.status === "completed") complete.add(key(row));
      if (observed.status === "pending" && observed.next_action === "wait" && observed.execution_owner === "busy") {
        live.set(key(row),row);
      } else live.delete(key(row));
    };
    for (const row of admission.shots) {
      if (row.action === "generate" && inputs.has(row.task_id)) pending.push(row);
      else await update(row,signal);
    }
    let waitRemaining = policy.follow_dependencies_ms ?? 0;
    while (true) {
      signal.throwIfAborted();
      const remaining = pending.filter(row => !attempted.has(row.task_id));
      const wave = remaining.filter(row => row.depends_on.every(dep => complete.has(key(dep))));
      if (!wave.length) {
        const watching = new Set(remaining.flatMap(row => row.depends_on.map(key)).filter(id => live.has(id)));
        if (!watching.size || !waitRemaining) break;
        const delay = Math.min(waitRemaining, 5_000);
        waitRemaining -= delay;
        await sleep(delay,undefined,{signal});
        checkSnapshot();
        for (const id of watching) await update(live.get(id)!,signal);
        continue;
      }
      // Programmatic DSH calls: no model loop, credentials or media leave the original owner.
      const {runIndependentWork} = await import("@onepix/dsh-integration");
      await runIndependentWork(wave.map(row => async (active:AbortSignal) => {
        checkSnapshot();
        attempted.add(row.task_id);
        const child = inputs.get(row.task_id)!;
        for (const dependency of row.depends_on) {
          const parent = byKey.get(key(dependency));
          if (!parent || (await observe(parent,project_id,active)).status !== "completed") return;
        }
        const priorChild = await ports.existing(child);
        active.throwIfAborted();
        checkSnapshot();
        if (priorChild === "conflict") {
          failed.add(row.task_id);
          return;
        }
        try {
          // The shot may have been claimed in another client during the wait.
          if (!priorChild) await ports.dispatch(child,snapshot_id,owned);
        } catch {
          active.throwIfAborted();
          failed.add(row.task_id);
        }
        await update(row,active);
      }),policy.concurrency,signal);
    }
    return report(admission,signal,failed);
  }

  async function lookup(query:Query,signal:AbortSignal) {
    const found = new Map<string,Binding & {batch_id:string}>();
    const readers = new Map<string,ReturnType<typeof batchProgress>>();
    for (const batch of await ports.store.listEpisodes()) {
      if (batch.project_id !== query.project_id || batch.series_id !== query.series_id) continue;
      for (const row of batch.shots) {
        if (row.episode_id !== query.episode_id || query.shot_id && query.shot_id !== row.shot_id ||
          query.take_id && query.take_id !== row.take_id) continue;
        const id = hash([row.shot_id,row.take_id,row.task_id,row.resource]);
        const existing = found.get(id);
        if (!existing || existing.action === "blocked" || row.action === "generate") {
          found.set(id,{...row,batch_id:batch.batch_id});
          if (!readers.has(batch.batch_id)) readers.set(batch.batch_id,batchProgress(batch,signal));
        }
      }
    }
    const shots = [];
    for (const row of found.values()) shots.push(visibleRow(row,await readers.get(row.batch_id)!(row)));
    return {status:shots.length ? "ready" as const : "unknown" as const,
      value:{...query,shots,...nextShotAction(shots),automatic_retry:false}};
  }

  return {
    preflight: async (request:Request,signal:AbortSignal) => (await prepare(request,signal)).result,
    status: async (id:string,signal:AbortSignal) => {
      const batch = await ports.store.getEpisodes(id);
      return batch && report(batch,signal);
    },
    start,lookup,
  };
}
