import { creationAdmissionAuthorization, creationAdmissionIdentity, type CreationTurnV2 } from "@onepix/agent-contracts";
import type { CreationStateV2 } from "@onepix/application";
import { onePixErrorCodeSchema, type TaskSessionV1 } from "@onepix/domain";
import { seriesProductionOutputSchema } from "@onepix/pipelines";
import type { DesktopCreationEntry } from "./creation-entry.js";
import { intentDigest } from "./creation-intent.js";

type OutcomeOwner = {
  admissions: Pick<DesktopCreationEntry["admissions"], "get">;
  dependencies: Pick<DesktopCreationEntry["dependencies"], "events" | "productionView"> & {
    tasks: Pick<DesktopCreationEntry["dependencies"]["tasks"], "loadRun">;
  };
};

/** Read the latest native run as observation only. The operation and its recovery state remain authoritative. */
export async function readCreationNativeOutcome(
  entry: OutcomeOwner,
  state: CreationStateV2,
  metadata: Pick<TaskSessionV1, "task_session_id" | "project_id" | "run_task_ids">,
  signal: AbortSignal,
): Promise<CreationTurnV2["native_outcome"]> {
  const {document, session} = state;
  const taskId = metadata.run_task_ids.at(-1);
  const operation = state.operations.findLast(item => item.provider_id === "desktop_pipeline");
  if (!taskId || !operation?.dispatched_at || operation.provider_receipt !== taskId ||
      metadata.task_session_id !== session.task_session_id || metadata.project_id !== session.project_id) return;

  signal.throwIfAborted();
  const retained = await Promise.all([
    entry.admissions.get(operation.id),
    entry.dependencies.tasks.loadRun(taskId),
  ]).catch(() => undefined);
  signal.throwIfAborted();
  if (!retained) return;
  const [admission, run] = retained;
  if (!admission || !run || "kind" in admission.request || admission.operation_id !== operation.id ||
      admission.task_id !== taskId || admission.task_session_id !== session.task_session_id ||
      admission.scope !== session.scope || admission.project_id !== session.project_id ||
      admission.identity_digest !== intentDigest(creationAdmissionIdentity(admission)) ||
      admission.input_digest !== operation.input_digest || admission.input_digest !== intentDigest(admission.request) ||
      admission.document.id !== document.id || admission.document.revision !== operation.document_revision ||
      intentDigest(operation.authorization) !== intentDigest(creationAdmissionAuthorization(admission)) ||
      (admission.source.kind === "stage" && operation.admission_digest !== admission.identity_digest) ||
      run.task_id !== taskId || run.origin?.kind !== "creation" || run.origin.operation_id !== operation.id ||
      run.origin.task_session_id !== session.task_session_id || run.pipeline_id !== admission.request.pipeline_id ||
      run.pipeline_version !== admission.request.pipeline_version) return;

  const policy = session.execution_policy;
  const source = admission.source;
  const matchesPolicy = source.kind === "direct"
    ? policy.mode === "direct" && policy.submitted_input_revision === admission.input_revision
    : source.kind === "approved_plan"
      ? policy.mode === "plan_review" && policy.approved_plan_revision === source.plan_revision
      : intentDigest(source.execution_policy) === intentDigest(policy);
  if (!matchesPolicy) return;

  const {production_phase: phase} = state;
  const proof = phase?.proof;
  const phaseWork = phase?.derivations?.at(-1)?.proof.to ?? {
    revision: proof?.prepared_document_revision, digest: proof?.prepared_document_digest,
  };
  const currentDigest = intentDigest(document);
  const matchedPhase = proof?.task_id === taskId && proof.pipeline_operation_id === operation.id &&
    proof.request_digest === operation.input_digest && proof.original_document_revision === operation.document_revision &&
    phaseWork.revision === document.revision && phaseWork.digest === currentDigest;
  const completed = operation.status === "succeeded" && operation.outcome?.status === "succeeded" &&
    operation.outcome.provider_receipt === taskId &&
    !operation.provider_calls?.some(call => call.status === "dispatched" || call.status === "unknown");
  const adoptionId = `adopt_${intentDigest(operation.id)}`;
  const adopted = run.status === "completed" && completed && state.receipts.some(receipt =>
    receipt.operation_id === adoptionId && receipt.document_revision === document.revision);
  if (intentDigest(admission.document) !== currentDigest && !matchedPhase && !adopted) return;

  if (run.status === "completed" && !completed) return {status:"unknown"};
  const error = run.error && ["failed", "interrupted", "cancelled"].includes(run.status)
    ? {code:run.error.code,retryable:run.error.retryable,...(run.error.diagnostic ? {diagnostic:run.error.diagnostic} : {})} : undefined;
  let pending: NonNullable<CreationTurnV2["native_outcome"]>["series_audio_pending"];
  let episodeFailures: NonNullable<CreationTurnV2["native_outcome"]>["series_episode_failures"];
  let sharedFailure: NonNullable<CreationTurnV2["native_outcome"]>["series_shared_failure"];
  if (adopted && document.work_kind === "series" && document.series.delivery?.task_id === taskId &&
      run.pipeline_id === "series-production" && operation.outcome?.status === "succeeded" && operation.outcome.results &&
      intentDigest(operation.outcome.results) === intentDigest([document.series.delivery])) {
    const view = await entry.dependencies.productionView?.read(session.task_session_id, signal).catch(() => undefined);
    const completedEvent = (await entry.dependencies.events?.read(taskId))?.findLast(row=>row.kind === "pipeline" && row.event.type === "pipeline.completed");
    const terminal = completedEvent?.kind === "pipeline" && completedEvent.event.type === "pipeline.completed"
      ? seriesProductionOutputSchema.safeParse(completedEvent.event.output) : undefined;
    const generated = terminal?.success && terminal.data.task_id === taskId &&
      intentDigest(terminal.data.delivery_reference) === intentDigest(document.series.delivery) ? terminal.data.delivery : undefined;
    signal.throwIfAborted();
    if (generated?.status === "partial" || !generated && view?.series?.current && view.series.delivery_status === "partial") {
      const episodes = generated ? generated.episodes.map(episode=>({
        ...episode,
        title:view?.series?.episodes.find(row=>row.episode_id === episode.episode_id)?.title ?? episode.episode_id,
        playable:Boolean(episode.output?.final_video), failure_code:onePixErrorCodeSchema.safeParse(episode.reason).data,
      })) : view?.series?.episodes.map(episode=>({...episode,playable:Boolean(episode.content?.final_video)})) ?? [];
      pending = episodes.flatMap(({episode_id,title,audio_gaps,playable}) =>
        audio_gaps ? [{episode_id,title,playable,audio_gaps}] : []);
      episodeFailures = episodes.flatMap(({episode_id,title,status,failure_code}) =>
        status === "failed" && failure_code ? [{episode_id,title,code:failure_code}] : []);
      if (view?.series?.shared_status === "failed") sharedFailure = view.series.shared_failure_code;
    }
  }
  return {status:run.status,...(error ? {error} : {}),...(pending?.length ? {series_audio_pending:pending} : {}),
    ...(episodeFailures?.length ? {series_episode_failures:episodeFailures} : {}),...(sharedFailure ? {series_shared_failure:sharedFailure} : {})};
}
