import type {
  AgentActivityEventV1,
  AgentPlanningFailureReason,
  AgentPlanningFailureStage,
  AgentPublicErrorV1,
} from "@onepix/agent-contracts";
import type { AgentActivitySnapshotViewV1 } from "@onepix/contracts";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  CircleSlash2,
  LoaderCircle,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey } from "../../localization/catalogs.js";
import type { Translate } from "../../localization/core.js";

interface AgentProcessDisclosureProps {
  readonly autoExpandFailure?: boolean;
  readonly onLayoutChange?: () => void;
  readonly snapshot?: AgentActivitySnapshotViewV1;
}

export function AgentProcessDisclosure({
  autoExpandFailure = true,
  onLayoutChange,
  snapshot,
}: AgentProcessDisclosureProps): React.JSX.Element {
  const { t } = useI18n();
  const regionId = useId();
  const [expanded, setExpanded] = useState(false);
  const sessionId = activitySessionId(snapshot);
  const activities = snapshot?.record_status === "available"
    ? snapshot.snapshot.activities
    : [];
  const failedSequence = activities.reduce(
    (latest, activity) => activity.status === "failed"
      ? Math.max(latest, activity.sequence)
      : latest,
    0,
  );
  const autoOpenedFailure = useRef(failedSequence);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const previousSessionId = useRef(sessionId);

  useEffect(() => {
    if (previousSessionId.current === sessionId) return;
    previousSessionId.current = sessionId;
    autoOpenedFailure.current = failedSequence;
    setExpanded(false);
  }, [failedSequence, sessionId]);

  useEffect(() => {
    if (!autoExpandFailure) return;
    if (failedSequence <= autoOpenedFailure.current) return;
    autoOpenedFailure.current = failedSequence;
    setExpanded(true);
    const turn = sectionRef.current?.closest(".agent-conversation-turn");
    if (turn?.contains(document.activeElement) === true) toggleRef.current?.focus();
  }, [autoExpandFailure, failedSequence]);

  useLayoutEffect(() => {
    onLayoutChange?.();
  }, [expanded, onLayoutChange]);

  const summary = processSummary(snapshot, t);
  const available = snapshot?.record_status === "available" && activities.length > 0;
  const running = activities.some(({ status }) => status === "running");

  return (
    <section className="agent-process" ref={sectionRef}>
      <button
        aria-controls={available ? regionId : undefined}
        aria-expanded={available ? expanded : false}
        className="agent-process__toggle"
        disabled={!available}
        onClick={() => setExpanded((current) => !current)}
        ref={toggleRef}
        type="button"
      >
        {available && expanded
          ? <ChevronDown aria-hidden="true" size={16} />
          : <ChevronRight aria-hidden="true" size={16} />}
        <ProcessSummaryIcon
          activities={activities}
          recordStatus={snapshot?.record_status}
        />
        <span {...(running ? { role: "status" } : {})}>{summary}</span>
      </button>
      {available && expanded ? (
        <div
          aria-label={t("agent.process.details")}
          className="agent-process__details"
          id={regionId}
          role="region"
        >
          <ol className="agent-process__list">
            {activities.map((activity) => (
              <li
                className={`agent-process__item agent-process__item--${activity.status}`}
                key={activity.activity_id}
                {...(activity.status === "failed"
                  ? { role: "alert" }
                  : activity.status === "running"
                  ? { role: "status" }
                  : {})}
              >
                <ActivityStatusIcon status={activity.status} />
                <span className="agent-process__content">
                  <span className="agent-process__title">
                    {t(activityKindKey(activity.kind))}
                  </span>
                  <span className="agent-process__meta">
                    {activityDetail(activity, t)}
                  </span>
                </span>
                <span className="agent-process__state">
                  {t(activityStatusKey(activity.status))}
                  {activity.duration_ms === undefined
                    ? null
                    : ` · ${t("agent.process.duration", {
                      duration: activity.duration_ms,
                    })}`}
                </span>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </section>
  );
}

function ProcessSummaryIcon({
  activities,
  recordStatus,
}: {
  readonly activities: readonly AgentActivityEventV1[];
  readonly recordStatus: AgentActivitySnapshotViewV1["record_status"] | undefined;
}): React.JSX.Element {
  if (recordStatus === undefined || recordStatus === "unavailable") {
    return <CircleSlash2 aria-hidden="true" size={16} />;
  }
  if (recordStatus === "missing" || activities.length === 0) {
    return <CircleDashed aria-hidden="true" size={16} />;
  }
  if (activities.some(({ status }) => status === "failed")) {
    return <AlertCircle aria-hidden="true" size={16} />;
  }
  if (activities.some(({ status }) => status === "running")) {
    return <LoaderCircle aria-hidden="true" className="spin" size={16} />;
  }
  if (activities.some(({ status }) => status === "interrupted")) {
    return <CircleDashed aria-hidden="true" size={16} />;
  }
  return <CheckCircle2 aria-hidden="true" size={16} />;
}

function ActivityStatusIcon({
  status,
}: {
  readonly status: AgentActivityEventV1["status"];
}): React.JSX.Element {
  switch (status) {
    case "running": return <LoaderCircle aria-hidden="true" className="spin" size={15} />;
    case "completed": return <CheckCircle2 aria-hidden="true" size={15} />;
    case "failed": return <AlertCircle aria-hidden="true" size={15} />;
    case "skipped": return <CircleSlash2 aria-hidden="true" size={15} />;
    case "interrupted": return <CircleDashed aria-hidden="true" size={15} />;
  }
}

function processSummary(
  snapshot: AgentActivitySnapshotViewV1 | undefined,
  t: Translate,
): string {
  if (snapshot === undefined || snapshot.record_status === "unavailable") {
    return t("agent.process.summary.unavailable");
  }
  if (snapshot.record_status === "missing") {
    return t("agent.process.summary.noRecord");
  }
  const activities = snapshot.snapshot.activities;
  if (activities.length === 0) return t("agent.process.summary.noRecord");
  const failed = [...activities].reverse().find(({ status }) => status === "failed");
  if (failed !== undefined) {
    return failed.error?.diagnostic === undefined
      ? t("agent.process.summary.failed")
      : t("agent.process.summary.failedStage", {
        stage: t(failureStageKey(failed.error.diagnostic.stage)),
      });
  }
  const running = [...activities].reverse().find(({ status }) => status === "running");
  if (running !== undefined) {
    return t("agent.process.summary.running", {
      step: t(activityKindKey(running.kind)),
    });
  }
  if (activities.some(({ status }) => status === "interrupted")) {
    return t(
      activities.length === 1
        ? "agent.process.summary.interruptedOne"
        : "agent.process.summary.interruptedMany",
      { count: activities.length },
    );
  }
  const memory = activities.find(({ kind }) => kind === "memory_loading");
  const knowledge = activities.find(({ kind }) => kind === "knowledge_retrieval");
  const skills = activities.find(({ kind }) => kind === "skill_resolution");
  return t(
    activities.length === 1
      ? "agent.process.summary.completeOne"
      : "agent.process.summary.completeMany",
    {
      count: activities.length,
      knowledge: knowledge?.kind === "knowledge_retrieval"
        ? knowledge.detail?.cited_count ?? 0
        : 0,
      memory: memory?.kind === "memory_loading" ? memory.detail?.item_count ?? 0 : 0,
      skills: skills?.kind === "skill_resolution" ? skills.detail?.skills.length ?? 0 : 0,
    },
  );
}

function activityDetail(activity: AgentActivityEventV1, t: Translate): string {
  const evidence = activityEvidenceDetail(activity, t);
  return activity.error === undefined
    ? evidence
    : `${evidence} · ${activityFailureDetail(activity.error, t)}`;
}

function activityEvidenceDetail(activity: AgentActivityEventV1, t: Translate): string {
  if (activity.detail === undefined) return t(activityStatusKey(activity.status));
  switch (activity.kind) {
    case "request_resolution": {
      const detail = activity.detail;
      return t("agent.process.request", {
        count: detail.target_artifact_count,
        pipeline: `${detail.pipeline.id}@${detail.pipeline.version}`,
      });
    }
    case "model_selection": {
      const detail = activity.detail;
      return detail.workflow_display_name === undefined
        ? t("agent.process.model", {
          model: detail.model_display_name,
          provider: detail.provider_display_name,
        })
        : t("agent.process.modelWorkflow", {
          model: detail.model_display_name,
          provider: detail.provider_display_name,
          workflow: detail.workflow_display_name,
        });
    }
    case "skill_resolution": {
      const detail = activity.detail;
      return detail.skills.length === 0
        ? t("agent.process.skills.none")
        : t("agent.process.skills", {
          count: detail.skills.length,
          references: detail.skills.map(({ id, version }) => `${id}@${version}`).join(", "),
        });
    }
    case "memory_loading": {
      const detail = activity.detail;
      return detail.scopes.length === 0
        ? t("agent.process.memory.none", { items: detail.item_count })
        : t("agent.process.memory", {
          items: detail.item_count,
          references: detail.scopes.map(({ id, kind }) => `${kind}:${id}`).join(", "),
        });
    }
    case "knowledge_retrieval": {
      const detail = activity.detail;
      const counts = detail.retrieved_count === 0
        ? t("agent.process.knowledge.none")
        : t("agent.process.knowledge", {
          cited: detail.cited_count,
          retained: detail.retained_count,
          retrieved: detail.retrieved_count,
        });
      return detail.citations.length === 0
        ? counts
        : `${counts} · ${t("agent.process.knowledge.sources", {
          references: detail.citations.map(({ display_label: label }) => label).join(", "),
        })}`;
    }
    case "tool_validation": {
      const detail = activity.detail;
      return detail.tools.length === 0
        ? t("agent.process.tools.none")
        : t("agent.process.tools", {
          count: detail.tools.length,
          references: detail.tools.map(({ id, version }) => `${id}@${version}`).join(", "),
        });
    }
    case "plan_generation": {
      const detail = activity.detail;
      return t("agent.process.planRequests", { count: detail.request_count });
    }
    case "managed_tool_invocation": {
      const detail = activity.detail;
      return t("agent.process.managedTool", {
        citations: detail.citations.length,
        results: detail.result_count,
        tool: detail.tool,
      });
    }
    case "plan_validation": {
      const detail = activity.detail;
      return t("agent.process.validation", { count: detail.step_count });
    }
    case "task_start": {
      const detail = activity.detail;
      return t("agent.process.task", { task: detail.pipeline_task_id });
    }
  }
}

function activityFailureDetail(error: AgentPublicErrorV1, t: Translate): string {
  if (error.diagnostic === undefined) {
    return t("agent.process.failure.code", { code: error.code });
  }
  return t("agent.failure.message", {
    action: t(failureActionKey(error.diagnostic.reason, error.retryable)),
    code: error.diagnostic.reason,
    reason: t(failureReasonKey(error.diagnostic.reason)),
    stage: t(failureStageKey(error.diagnostic.stage)),
  });
}

function failureStageKey(stage: AgentPlanningFailureStage): MessageKey {
  switch (stage) {
    case "context_assembly": return "agent.failure.stage.contextAssembly";
    case "model_planning": return "agent.failure.stage.modelPlanning";
    case "plan_validation": return "agent.failure.stage.planValidation";
    case "task_start": return "agent.failure.stage.taskStart";
    case "session_recovery": return "agent.failure.stage.sessionRecovery";
  }
}

function failureReasonKey(reason: AgentPlanningFailureReason): MessageKey {
  switch (reason) {
    case "agent_unavailable": return "agent.failure.reason.agentUnavailable";
    case "execution_model_unavailable": return "agent.failure.reason.executionModelUnavailable";
    case "invalid_planning_input": return "agent.failure.reason.invalidPlanningInput";
    case "model_output_invalid_json": return "agent.failure.reason.modelOutputInvalidJson";
    case "model_output_schema_mismatch": return "agent.failure.reason.modelOutputSchemaMismatch";
    case "prompt_too_large": return "agent.failure.reason.promptTooLarge";
    case "provider_authentication_failed": return "agent.failure.reason.providerAuthenticationFailed";
    case "provider_configuration_invalid": return "agent.failure.reason.providerConfigurationInvalid";
    case "provider_network_unavailable": return "agent.failure.reason.providerNetworkUnavailable";
    case "provider_permission_denied": return "agent.failure.reason.providerPermissionDenied";
    case "provider_quota_exceeded": return "agent.failure.reason.providerQuotaExceeded";
    case "provider_rate_limited": return "agent.failure.reason.providerRateLimited";
    case "provider_request_rejected": return "agent.failure.reason.providerRequestRejected";
    case "provider_request_failed": return "agent.failure.reason.providerRequestFailed";
    case "provider_timeout": return "agent.failure.reason.providerTimeout";
    case "provider_unavailable": return "agent.failure.reason.providerUnavailable";
    case "stale_context": return "agent.failure.reason.staleContext";
    case "unexpected_internal_failure": return "agent.failure.reason.unexpectedInternalFailure";
  }
}

function failureActionKey(
  reason: AgentPlanningFailureReason,
  retryable: boolean,
): MessageKey {
  switch (reason) {
    case "execution_model_unavailable": return "agent.failure.action.changeModel";
    case "invalid_planning_input": return "agent.failure.action.checkSettings";
    case "prompt_too_large": return "agent.failure.action.reduceContext";
    case "provider_authentication_failed":
    case "provider_configuration_invalid":
    case "provider_permission_denied":
      return "agent.failure.action.checkSettings";
    case "provider_quota_exceeded": return "agent.failure.action.checkQuota";
    case "provider_rate_limited": return "agent.failure.action.retry";
    case "provider_request_rejected": return "agent.failure.action.changeModel";
    case "provider_network_unavailable":
    case "provider_request_failed": return "agent.failure.action.checkProvider";
    case "provider_timeout":
    case "provider_unavailable":
      return "agent.failure.action.checkProvider";
    case "agent_unavailable":
    case "model_output_invalid_json":
    case "model_output_schema_mismatch":
    case "stale_context":
    case "unexpected_internal_failure":
      return retryable ? "agent.failure.action.retry" : "agent.failure.action.checkSettings";
  }
}

function activityKindKey(kind: AgentActivityEventV1["kind"]): MessageKey {
  switch (kind) {
    case "request_resolution": return "agent.process.kind.requestResolution";
    case "model_selection": return "agent.process.kind.modelSelection";
    case "skill_resolution": return "agent.process.kind.skillResolution";
    case "memory_loading": return "agent.process.kind.memoryLoading";
    case "knowledge_retrieval": return "agent.process.kind.knowledgeRetrieval";
    case "tool_validation": return "agent.process.kind.toolValidation";
    case "plan_generation": return "agent.process.kind.planGeneration";
    case "managed_tool_invocation": return "agent.process.kind.managedToolInvocation";
    case "plan_validation": return "agent.process.kind.planValidation";
    case "task_start": return "agent.process.kind.taskStart";
  }
}

function activityStatusKey(status: AgentActivityEventV1["status"]): MessageKey {
  switch (status) {
    case "running": return "agent.process.status.running";
    case "completed": return "agent.process.status.completed";
    case "skipped": return "agent.process.status.skipped";
    case "failed": return "agent.process.status.failed";
    case "interrupted": return "agent.process.status.interrupted";
  }
}

function activitySessionId(snapshot: AgentActivitySnapshotViewV1 | undefined): string {
  if (snapshot === undefined) return "unavailable";
  return snapshot.record_status === "available"
    ? snapshot.snapshot.agent_session_id
    : snapshot.agent_session_id;
}
