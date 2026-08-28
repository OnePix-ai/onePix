import type { AgentActivityEventV1 } from "@onepix/agent-contracts";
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
import { useEffect, useId, useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey } from "../../localization/catalogs.js";
import type { Translate } from "../../localization/core.js";

interface AgentProcessDisclosureProps {
  readonly autoExpandFailure?: boolean;
  readonly snapshot?: AgentActivitySnapshotViewV1;
}

export function AgentProcessDisclosure({
  autoExpandFailure = true,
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
    toggleRef.current?.focus();
  }, [autoExpandFailure, failedSequence]);

  const summary = processSummary(snapshot, t);
  const available = snapshot?.record_status === "available";

  return (
    <section className="agent-process">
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
        <ProcessSummaryIcon activities={activities} available={available} />
        <span>{summary}</span>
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
                {...(activity.status === "failed" ? { role: "alert" } : {})}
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
  available,
}: {
  readonly activities: readonly AgentActivityEventV1[];
  readonly available: boolean;
}): React.JSX.Element {
  if (!available) return <CircleSlash2 aria-hidden="true" size={16} />;
  if (activities.some(({ status }) => status === "failed")) {
    return <AlertCircle aria-hidden="true" size={16} />;
  }
  if (activities.some(({ status }) => status === "running")) {
    return <LoaderCircle aria-hidden="true" className="spin" size={16} />;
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
  const activities = snapshot.snapshot.activities;
  if (activities.some(({ status }) => status === "failed")) {
    return t("agent.process.summary.failed");
  }
  const running = [...activities].reverse().find(({ status }) => status === "running");
  if (running !== undefined) {
    return t("agent.process.summary.running", {
      step: t(activityKindKey(running.kind)),
    });
  }
  return t("agent.process.summary.complete", { count: activities.length });
}

function activityDetail(activity: AgentActivityEventV1, t: Translate): string {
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
      return t("agent.process.memory", {
        items: detail.item_count,
        scopes: detail.scopes.length,
      });
    }
    case "knowledge_retrieval": {
      const detail = activity.detail;
      return detail.retrieved_count === 0
        ? t("agent.process.knowledge.none")
        : t("agent.process.knowledge", {
          cited: detail.cited_count,
          retained: detail.retained_count,
          retrieved: detail.retrieved_count,
        });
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
