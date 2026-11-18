import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { canonicalAgentJson, recordFileName } from "../../../packages/persistence/src/agent-record-file.ts";

const digest = value => createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
const same = (a, b) => a != null && b != null && canonicalAgentJson(a) === canonicalAgentJson(b);
const stops = new Set(["model_request_failed","recovery_exhausted","recovery_not_allowed","context_limit","provider_context_limit","context_compaction_failed"]);
const incident = (reason, timestamp) => ({reason, started_at:timestamp, outcome:"unresolved", elapsed_ms:null, rescue_requests:0});
function settle(entry, outcome, timestamp) {
  entry.outcome = outcome;
  const elapsed = Date.parse(timestamp) - Date.parse(entry.started_at);
  if (outcome === "progressed" && Number.isFinite(elapsed) && elapsed >= 0) entry.elapsed_ms = elapsed;
}

function committedAction(p) {
  if ((p.type !== "action.observation" && p.type !== "action.reconciliation") || p.status !== "succeeded") return false;
  const value = p.output?.status === "ok" ? p.output.value : p.output;
  if (value?.saved === false || value?.rejection !== undefined || value?.settlement === "pending") return false;
  if (value?.applied !== false) return true;
  // Saving a new resource can succeed without applying it to the current work.
  return value.saved === true && ["settled","not_required"].includes(value.settlement) && !!value.receipt?.resource_ref;
}

export function creationInterruptions(events) {
  const incidents = [], reviewEdits = new Set(), cancellations = new Set(), explicitRescues = new Set(), messages = new Set();
  const uncertain = new Set();
  let pending;
  for (const {payload:p, timestamp, event_id} of events) {
    function stop(reason) {
      if (!pending) { pending = incident(reason, timestamp); incidents.push(pending); }
    }
    function close(outcome) {
      if (pending) settle(pending, outcome, timestamp);
      pending = undefined;
      uncertain.clear();
    }
    if (p.type === "user.message") {
      messages.add(event_id);
      if (p.invalidated_review_id) reviewEdits.add(event_id);
    }
    if (p.type === "phase.feedback.request") reviewEdits.add(p.binding?.feedback.event_id ?? event_id);
    if (p.type === "control.notice" && p.restart_recovery && p.text.startsWith("Continue creation: ")) {
      if (pending && !explicitRescues.has(event_id)) pending.rescue_requests++;
      explicitRescues.add(event_id);
    }
    if (p.type === "continuation.cancel") {
      if (p.reason === "user_cancelled") { cancellations.add(p.continuation_id ?? event_id); close("cancelled"); }
      if (p.reason === "superseded_by_authorized_intent") close("superseded");
    }
    // A supplemental conversation can fail or progress while the main action is still running.
    if (p.conversation_id) continue;
    if (p.type === "planning.observation") stop("planning_failed");
    if (p.type === "continuation.yield" && stops.has(p.reason)) stop(p.reason);
    if (p.type === "model.unknown") { stop("original_model_unknown"); uncertain.add(p.request_event_id); }
    if (p.type === "model.decision" || p.type === "model.failure") uncertain.delete(p.request_event_id);
    if (p.type === "action.observation" || p.type === "action.reconciliation") {
      if (p.status === "unknown") { stop("original_action_unknown"); uncertain.add(p.operation_id); }
      if (p.status === "succeeded" || p.status === "failed") uncertain.delete(p.operation_id);
    }
    const committed = p.type === "application.receipt" || p.type === "continuation.finish" && p.reason === "completed" || committedAction(p);
    if (pending && committed && !uncertain.size) close("progressed");
  }
  const unclassifiedContinues = events.filter(({payload:p})=>p.type === "control.notice" && p.text.startsWith("Continue creation: ") && !p.restart_recovery).length;
  return { incidents, explicit_continue_requests:explicitRescues.size,unclassified_continue_notices:unclassifiedContinues, review_edits:reviewEdits.size, user_cancellations:cancellations.size,
    other_user_messages:[...messages].filter(id=>!reviewEdits.has(id)).length };
}

export function pipelineInterruptions(rows) {
  const incidents = [];
  let pending, resumed = false;
  for (const {kind, event} of rows) {
    if (kind !== "pipeline") continue;
    if (event.type === "pipeline.failed" && !pending) { pending = incident("pipeline_failed", event.timestamp); incidents.push(pending); }
    if (!pending) continue;
    if (event.type === "pipeline.resumed") {
      resumed = true;
      pending.unattributed_resume_events = (pending.unattributed_resume_events ?? 0) + 1;
    }
    if (event.type === "pipeline.cancelled" || resumed && ["stage.completed","pipeline.completed"].includes(event.type)) {
      settle(pending, event.type === "pipeline.cancelled" ? "cancelled" : "progressed", event.timestamp);
      pending = undefined; resumed = false;
    }
  }
  return incidents;
}

export function paidDuplicates(operations) {
  const groups = new Map();
  let calls = 0, unassessable = 0;
  for (const op of operations) {
    for (const call of op.provider_calls ?? []) {
      calls++;
      if (!call.production_revision?.attempt_id || !call.production_revision.node_id || !call.request_digest || !call.provider_snapshot_digest ||
          !Number.isSafeInteger(call.actual_cost_microunits) || call.actual_cost_microunits < 0) { unassessable++; continue; }
      if (call.actual_cost_microunits === 0) continue;
      if (call.status !== "succeeded" || !call.result_ref || call.result_ref.task_id !== call.provider_task_id) { unassessable++; continue; }
      const key = JSON.stringify([op.id,call.provider_task_id,call.production_revision.attempt_id,call.production_revision.node_id,
        call.capability,call.provider_snapshot_digest,call.request_digest]);
      const proofs = groups.get(key) ?? new Map();
      const receipts = proofs.get(call.id) ?? new Set();
      receipts.add(canonicalAgentJson(call.result_ref)); proofs.set(call.id,receipts); groups.set(key, proofs);
    }
  }
  let duplicates = 0;
  for (const callsById of groups.values()) {
    const distinctReceipts = new Set();
    for (const receipts of callsById.values()) {
      if (receipts.size !== 1) { unassessable += receipts.size; continue; }
      for (const proof of receipts) distinctReceipts.add(proof);
    }
    duplicates += Math.max(0,distinctReceipts.size-1);
  }
  return { recorded_media_calls:calls,unassessable_calls:unassessable,confirmed_duplicate_submissions:duplicates };
}

export function videoPublication(state, proof) {
  const q = state?.current_quality, report = proof?.record, out = q?.output;
  if (state?.document.work_kind !== "video" || state.session.phase !== "completed" || state.session.current_stage !== "final" ||
      !report || report.subject !== "video" || report.stage !== "final" || report.task_session_id !== state.session.task_session_id ||
      q.report_id !== report.id || q.report_digest !== proof.digest || out?.kind !== "video" ||
      report.work.id !== state.document.id || report.work.revision !== state.document.revision || q.document_revision !== report.work.revision ||
      !report.artifacts.some(row=>same(row,out)) || !state.document.artifacts.some(row=>row.kind === "video" && same(row.content,out))) return;
  const op = state.operations.find(row=>row.id === report.origin.operation_id);
  if (op?.status === "succeeded" && !["asset-preparation","series-production","batch"].includes(op.capability) &&
      op.outcome?.status === "succeeded" && op.outcome.artifacts?.some(row=>same(row,out))) return out;
}

async function optionalText(path) {
  try {
    if (!(await lstat(path)).isFile()) throw Error("non_regular_record");
    return await readFile(path,"utf8");
  } catch (error) { if (error.code === "ENOENT") return undefined; throw error; }
}
async function readEnvelope(path) {
  const text = await optionalText(path);
  if (text === undefined) return;
  const value = JSON.parse(text);
  if (Object.keys(value).sort().join("|") !== "digest|record|schema_version" || value.schema_version !== 1 || value.digest !== digest(value.record)) throw Error("invalid_record_digest");
  return value;
}
function recordPath(root, store, id) { return join(root,"agent",store,recordFileName(id)); }
async function record(root, store, id) { return readEnvelope(recordPath(root,store,id)); }
async function journal(root, id) {
  const store = "creation-journals-v2", key = id + ":head", head = await record(root,store,key);
  if (!head) return;
  const count = head.record.event_count;
  if (head.record.task_session_id !== id || !Number.isSafeInteger(count) || count < 0) throw Error("invalid_journal_head");
  const events = [];
  for (let start = 0; start < count; start += 16) {
    const batch = await Promise.all(Array.from({length:Math.min(16,count-start)}, async (_,i) => {
      const seq = start+i, e = (await record(root,store,id+":event:"+seq))?.record;
      if (e?.task_session_id !== id || e.sequence !== seq || !e.payload?.type || !Number.isFinite(Date.parse(e.timestamp))) throw Error("incomplete_committed_journal");
      return e;
    }));
    events.push(...batch);
  }
  if ((await record(root,store,key))?.digest !== head.digest) throw Error("journal_moved");
  return events;
}

async function ownedRun(root, id, sessionId) {
  if (!/^task_[a-zA-Z0-9_-]+$/u.test(id)) throw Error("invalid_run_id");
  const dir = join(root,"tasks",id), runText = await optionalText(join(dir,"run.json")), events = await optionalText(join(dir,"events.ndjson"));
  if (!runText || events === undefined) return;
  const run = JSON.parse(runText);
  if (run.task_id !== id || run.origin?.task_session_id && run.origin.task_session_id !== sessionId) throw Error("run_owner_mismatch");
  const rows = events.split("\n").filter(Boolean).map(line=>JSON.parse(line));
  if (rows.some((row,i)=>row.task_id !== id || row.journal_sequence !== i)) throw Error("pipeline_journal_invalid");
  const pipeline = rows.filter(row=>row.kind === "pipeline");
  return {id,incidents:pipelineInterruptions(rows),status:run.status,origin:run.origin,
    resumes:pipeline.filter(row=>row.event.type === "pipeline.resumed").length,
    completed_history:pipeline[0]?.event.type === "pipeline.started" && pipeline.at(-1)?.event.type === "pipeline.completed"};
}
async function mediaMatches(root, ref) {
  if (!/^task_[a-zA-Z0-9_-]+$/u.test(ref.task_id)) return false;
  const dir = join(root,"tasks",ref.task_id), text = await optionalText(join(dir,"artifacts.json"));
  const records = text ? JSON.parse(text).artifacts : [];
  for (const row of records.filter(row=>row.task_id === ref.task_id && row.kind === "video" && row.sha256 === ref.digest)) {
    const actual = await realpath(resolve(dir,row.path)).catch(()=>undefined);
    if (!actual || !actual.startsWith(await realpath(dir) + sep)) continue;
    const stat = await lstat(actual);
    if (!stat.isFile() || !row.size || stat.size !== row.size) continue;
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(actual)) hash.update(chunk);
    if (hash.digest("hex") === ref.digest) return true;
  }
  return false;
}

// The lower bound currently certifies fully generated standard runs. Other production routes
// remain attributable only if/when their own complete media provenance can be demonstrated.
async function nativeSourceChain(root,state,output,report) {
  const op = state.operations.find(row=>row.id === report.origin.operation_id);
  if (op?.capability !== "standard" || state.operations.length !== 1) return false;
  const dir = join(root,"tasks",output.task_id), meta = await optionalText(join(dir,"metadata.json"));
  const input = meta && JSON.parse(meta).input;
  if (!input || input.bgm?.mode !== "none" || input.speech?.reference_audio) return false;
  const document = state.document;
  if (!document.timeline.clips.length) return false;
  const selected = [...document.timeline.clips,...document.audio_tracks.flatMap(track=>track.clips)].map(clip=>
    document.artifacts.find(row=>row.id === clip.artifact.id && row.revision === clip.artifact.revision)?.content);
  if (selected.some(ref=>ref?.task_id !== output.task_id || !["audio","image","video"].includes(ref.kind))) return false;
  const manifestText = await optionalText(join(dir,"task-resources.json"));
  if (!manifestText) return false;
  const manifest = JSON.parse(manifestText).resources, produced = new Set();
  for (const call of op.provider_calls ?? []) {
    if (!["speech","image","video"].includes(call.capability)) continue;
    const ref = call.result_ref;
    if (call.status !== "succeeded" || ref?.task_id !== output.task_id || !/^[a-f0-9]{64}$/u.test(ref.digest) ||
        !manifest.some(row=>row.task_id === ref.task_id && row.id === ref.id && row.digest === ref.digest && row.media_type === "application/json")) return false;
    const text = await optionalText(join(dir,"resources","j"+ref.digest.slice(0,58)+".json"));
    if (!text || createHash("sha256").update(text).digest("hex") !== ref.digest) return false;
    const proof = JSON.parse(text);
    if (proof.kind !== "creation-provider-result" || proof.call_id !== call.id || proof.provider_task_id !== output.task_id ||
        proof.request_digest !== call.request_digest || proof.provider_snapshot_digest !== call.provider_snapshot_digest || !proof.output?.artifact) return false;
    produced.add(canonicalAgentJson(proof.output.artifact));
  }
  return selected.every(ref=>produced.has(canonicalAgentJson(ref)));
}

export function rescueAttribution(facts) {
  if (!facts.verified) return "not_verified_final";
  if (facts.explicit_rescue) return "observed_rescue";
  if (!facts.complete_journals || !facts.original_request_to_completion || !["direct","plan_review"].includes(facts.policy) ||
      facts.extra_messages || facts.continue_requests || facts.unattributed_resumes || facts.other_interventions ||
      facts.external_inputs || !facts.native_source_chain) return "unattributed";
  return "observed_unassisted";
}

async function taskJourney(root,id) {
  const meta = (await record(root,"task-sessions",id))?.record;
  if (!meta || meta.deleted || meta.task_session_id !== id) throw Error("task_unavailable");
  const state = (await record(root,"creation-sessions-v2",id))?.record;
  if (state && state.session.task_session_id !== id) throw Error("creation_owner_mismatch");
  const events = await journal(root,id), creation = creationInterruptions(events ?? []);
  const runs = await Promise.all(meta.run_task_ids.map(run=>ownedRun(root,run,id)));
  const plans = await Promise.all(meta.agent_session_ids.map(key=>record(root,"agent-sessions",key)));
  if (plans.some((plan,i)=>plan && plan.record.agent_session_id !== meta.agent_session_ids[i])) throw Error("plan_owner_mismatch");
  const q = state?.current_quality;
  const proof = q ? await record(root,"creation-quality-reports-v2",q.report_id) : undefined;
  const output = videoPublication(state,proof);
  const kind = state?.document.work_kind ?? "unknown";
  let delivery = "undetermined";
  if (kind !== "unknown" && kind !== "video") delivery = "outside_single_video_cohort";
  else if (state && state.session.phase !== "completed") delivery = "not_completed";
  else if (output && runs.some(run=>run?.id === output.task_id && run.status === "completed" &&
      run.origin?.task_session_id === id && run.origin.operation_id === proof.record.origin.operation_id) && await mediaMatches(root,output)) delivery = "verified_final_video";
  const verified = delivery === "verified_final_video";
  const facts = {verified,complete_journals:!!events?.length && runs.length===1 && runs.every(run=>run?.completed_history) && plans.every(Boolean),
    original_request_to_completion:events?.[0]?.payload.type === "user.message" && events.some(e=>e.payload.type === "continuation.finish" && e.payload.reason === "completed"),
    policy:state?.session.execution_policy?.mode,extra_messages:Math.max(0,creation.other_user_messages-1),
    continue_requests:creation.explicit_continue_requests+creation.unclassified_continue_notices,
    unattributed_resumes:runs.filter(Boolean).reduce((n,r)=>n+r.resumes,0),explicit_rescue:creation.incidents.some(i=>i.rescue_requests>0),
    other_interventions:!!(creation.review_edits || creation.user_cancellations || state?.session.confirmations?.length || meta.recovery_messages?.length ||
      events?.some(e=>e.payload.type==="control.notice" && e.payload.text.startsWith("The user requested a task settings change."))),
    external_inputs:!!meta.agent_composition?.file_references?.length || !!meta.agent_composition?.source_selections?.context_attachments?.length ||
      !!state?.document.artifacts.some(a=>a.kind !== "text" && a.content.task_id !== output?.task_id),
    native_source_chain:verified && await nativeSourceChain(root,state,output,proof.record)};
  return {task_session_id:id,kind,delivery,rescue_attribution:rescueAttribution(facts),...(verified?{rescue_evidence:facts}:{}),journal_observed:events !== undefined,linked_runs:meta.run_task_ids.length,
    observed_runs:runs.filter(Boolean).length,linked_plans:plans.length,observed_plans:plans.filter(Boolean).length,
    approved_plans:plans.filter(r=>r?.record.approval_id).length,stage_confirmations:state?.session.confirmations?.length ?? 0,
    creation,pipeline:runs.filter(Boolean).flatMap(run=>run.incidents.map(i=>({...i,run_task_id:run.id}))),paid:paidDuplicates(state?.operations ?? [])};
}

export function summarize(rows, selected) {
  const tasks = rows.filter(row=>!row.unavailable), observed = tasks.filter(row=>row.journal_observed);
  const video = tasks.filter(row=>row.kind === "video"), confirmed = video.filter(row=>row.delivery === "verified_final_video").length;
  function incidents(items) {
    const times = items.map(i=>i.elapsed_ms).filter(Number.isFinite).sort((a,b)=>a-b);
    return { count:items.length, progressed:items.filter(i=>i.outcome==="progressed").length, unresolved:items.filter(i=>i.outcome==="unresolved").length,
      cancelled_or_superseded:items.filter(i=>["cancelled","superseded"].includes(i.outcome)).length,
      recovery_ms:{samples:times.length,p50:times.length?times[Math.ceil(times.length*0.5)-1]:null,p90:times.length?times[Math.ceil(times.length*0.9)-1]:null} };
  }
  const sum = (items,selector)=>items.reduce((n,item)=>n+selector(item),0);
  const interrupted = tasks.filter(row=>row.creation.incidents.length || row.pipeline.length).length;
  const known = tasks.filter(row=>row.journal_observed||row.observed_runs>0);
  const unassisted = video.filter(row=>row.rescue_attribution === "observed_unassisted").length;
  const unknownKind = selected-tasks.length+tasks.filter(row=>row.kind === "unknown").length;
  return { selected_tasks:selected, analyzed_tasks:tasks.length, evidence_unavailable_tasks:selected-tasks.length,
    delivery_without_extra_rescue:{observed_unassisted:unassisted,all_single_video_tasks:video.length,unknown_or_unreadable_work_kind:unknownKind,
      conservative_observed_rate:video.length+unknownKind?unassisted/(video.length+unknownKind):null,
      verified_final_with_observed_rescue:video.filter(r=>r.rescue_attribution==="observed_rescue").length,
      verified_final_unattributed:video.filter(r=>r.rescue_attribution==="unattributed").length},
    unexpected_interruptions:{affected_tasks:interrupted,tasks_with_a_journal_or_run:known.length,
      creation:incidents(tasks.flatMap(row=>row.creation.incidents)),pipeline:incidents(tasks.flatMap(row=>row.pipeline)),
      linked_runs:sum(tasks,r=>r.linked_runs),observed_runs:sum(tasks,r=>r.observed_runs)},
    human_rescue:{observed_creation_journals:observed.length,tasks_with_explicit_rescue:observed.filter(r=>r.creation.incidents.some(i=>i.rescue_requests)).length,
      original_run_resume_events_with_unknown_actor:sum(tasks,r=>sum(r.pipeline,i=>i.unattributed_resume_events??0)),
      explicit_requests_during_interruption:sum(observed,r=>sum(r.creation.incidents,i=>i.rescue_requests))},
    user_activity:{review_edit_requests:sum(observed,r=>r.creation.review_edits),explicit_user_cancellations:sum(observed,r=>r.creation.user_cancellations),
      unclassified_continue_notices:sum(observed,r=>r.creation.unclassified_continue_notices ?? 0),
      other_user_messages_unclassified:sum(observed,r=>r.creation.other_user_messages),approved_plans:sum(tasks,r=>r.approved_plans),
      observed_plans:sum(tasks,r=>r.observed_plans),linked_plans:sum(tasks,r=>r.linked_plans),stage_confirmations:sum(tasks,r=>r.stage_confirmations)},
    paid_media:{confirmed_duplicate_submissions_lower_bound:sum(tasks,r=>r.paid.confirmed_duplicate_submissions),
      recorded_calls:sum(tasks,r=>r.paid.recorded_media_calls),unassessable_calls:sum(tasks,r=>r.paid.unassessable_calls),all_provider_duplicate_rate:null},
    single_video_delivery:{verified_final:confirmed,video_tasks:video.length,unconfirmed_completed:video.filter(r=>r.delivery==="undetermined").length,
      outside_cohort:tasks.filter(r=>r.delivery==="outside_single_video_cohort").length,unknown_work_kind:tasks.filter(r=>r.kind==="unknown").length} };
}

const usage = `node --import ./scripts/register-typescript-relative-loader.mjs scripts/quality/agent-creation/journey.mjs [--root DATA_DIR] (--task TASK_SESSION_ID ... | --cohort FILE | --all) [--summary]
--cohort accepts one explicit task session ID per line. --task may be repeated. Default root is ~/.onepix/data.
Reads committed local records and hashes candidate final video files. JSON goes to stdout. No network or updates.
Creation and pipeline incidents have separate owners and can overlap. A failed optional action alone is not an interruption.
Recovery measures time to committed progress, including time offline. Explicit Continue after a recorded interruption is a lower bound on human rescue. Free text is unclassified.
A duplicate requires distinct positive settlements with the same operation, production attempt/node, request and provider, and distinct result receipts. No provider-wide billing rate is inferred.
Single-video delivery requires completed/final work, current final report, successful owning operation/run and matching media bytes. Series and asset packages have separate outcomes.
The conservative unassisted rate divides qualifying deliveries by every selected single video plus unknown work kinds. Qualifying evidence currently requires a complete native standard journey from original request to completion, every final media input traced to a native generation receipt, and no supplemental input, unattributed resume or unclassified extra user message. Missing evidence leaves a delivery unattributed. External human actions outside this local evidence cannot be measured.`;
async function main() {
  const {values} = parseArgs({options:{root:{type:"string"},task:{type:"string",multiple:true},cohort:{type:"string"},all:{type:"boolean"},summary:{type:"boolean"},help:{type:"boolean"}}});
  if (values.help) { console.log(usage); return; }
  if (Number(Boolean(values.task?.length))+Number(Boolean(values.cohort))+Number(Boolean(values.all)) !== 1) throw Error(usage);
  const root = resolve(values.root ?? join(homedir(),".onepix","data"));
  let ids = values.task ?? [];
  if (values.cohort) ids = (await readFile(values.cohort,"utf8")).split(/\r?\n/u).map(s=>s.trim()).filter(Boolean);
  if (values.all) {
    const dir = join(root,"agent","task-sessions");
    for (const name of await readdir(dir)) {
      if (!/^r[a-f0-9]{58}\.json$/u.test(name)) continue;
      const {record:meta} = await readEnvelope(join(dir,name));
      if (recordFileName(meta.task_session_id) !== name) throw Error("task_index_identity_mismatch");
      if (!meta.deleted) ids.push(meta.task_session_id);
    }
  }
  ids = [...new Set(ids)].sort();
  if (!ids.length || ids.some(id=>!/^task_session_[a-z0-9]{26}$/u.test(id))) throw Error("empty_or_invalid_cohort");
  const rows = [];
  for (const id of ids) {
    try { rows.push(await taskJourney(root,id)); }
    catch (error) { rows.push({task_session_id:id,unavailable:/^[a-z_]+$/u.test(error.message)?error.message:"unreadable_evidence"}); }
  }
  console.log(JSON.stringify({summary:summarize(rows,ids.length),...(values.summary?{unavailable:rows.filter(r=>r.unavailable)}:{tasks:rows})},null,2));
  if (rows.some(r=>r.unavailable)) process.exitCode = 2;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(error=>{console.error(error.message);process.exitCode=1;});
