import type { TaskResourceUsageV1 } from "@onepix/contracts";
import type { TaskId } from "@onepix/domain";
import { useEffect, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";

export interface TaskResourceStatusProps {
  readonly api: Pick<OnePixApi["history"], "resourceUsage">;
  readonly projectName?: string | undefined;
  readonly refreshKey: number | string;
  readonly taskId: TaskId;
  readonly taskTitle: string;
}

export function TaskResourceStatus({
  api,
  projectName,
  refreshKey,
  taskId,
  taskTitle,
}: TaskResourceStatusProps): React.JSX.Element {
  const { t } = useI18n();
  const [usage, setUsage] = useState<TaskResourceUsageV1>();
  const [failed, setFailed] = useState(false);
  const mounted = useRef(false);
  const requestGeneration = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      requestGeneration.current += 1;
    };
  }, []);

  useEffect(() => {
    const generation = ++requestGeneration.current;
    setUsage(undefined);
    setFailed(false);
    void api.resourceUsage(taskId).then(
      (next) => {
        if (mounted.current && generation === requestGeneration.current) {
          setUsage(next);
        }
      },
      () => {
        if (mounted.current && generation === requestGeneration.current) {
          setFailed(true);
        }
      },
    );
  }, [api, refreshKey, taskId]);

  return (
    <section
      aria-label={t("workspace.resource.summary")}
      className="task-resource-status"
      data-loading={usage === undefined && !failed ? "true" : "false"}
    >
      <div className="task-resource-identity">
        <strong title={taskTitle}>{taskTitle}</strong>
        <span title={projectName ?? t("workspace.project.other")}>
          {projectName ?? t("workspace.project.other")}
        </span>
      </div>
      <div className="task-resource-metrics">
        <Metric
          label={t("workspace.resource.requests")}
          value={usage === undefined ? "—" : formatCount(usage.generation_requests)}
        />
        <Metric
          label={t("workspace.resource.inputTokens")}
          title={tokenTitle(usage, t("workspace.resource.inputTokens"), t)}
          value={tokenValue(usage, "input_tokens")}
        />
        <Metric
          label={t("workspace.resource.outputTokens")}
          title={tokenTitle(usage, t("workspace.resource.outputTokens"), t)}
          value={tokenValue(usage, "output_tokens")}
        />
        <Metric
          label={t("workspace.resource.firstResponse")}
          value={usage?.first_response_ms === null || usage === undefined
            ? "—"
            : formatLatency(usage.first_response_ms)}
        />
        <Metric
          label={t("workspace.resource.activeDuration")}
          value={usage === undefined ? "—" : formatActiveDuration(usage.active_execution_ms, t)}
        />
        <Metric
          label={t("workspace.resource.cacheRate")}
          title={cacheTitle(usage, t)}
          value={cacheValue(usage)}
        />
      </div>
      {usage?.planning_measurements === "unavailable" ? <span role="status">{t("workspace.resource.planningUnavailable")}</span> : null}
      {failed ? (
        <span className="visually-hidden" role="status">
          {t("workspace.resource.unavailable")}
        </span>
      ) : null}
    </section>
  );
}

function Metric({
  label,
  title = label,
  value,
}: {
  readonly label: string;
  readonly title?: string;
  readonly value: string;
}): React.JSX.Element {
  return (
    <span aria-label={label} className="task-resource-metric" title={title}>
      {value}
    </span>
  );
}

function formatCount(value: number): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(value);
}

function tokenValue(
  usage: TaskResourceUsageV1 | undefined,
  key: "input_tokens" | "output_tokens",
): string {
  if (usage === undefined || usage.token_reporting === "not_applicable") return "—";
  const value = usage[key];
  if (value === null) return "—";
  const formatted = formatCount(value);
  return usage.token_reporting === "partial" ? `≥ ${formatted}` : formatted;
}

function tokenTitle(
  usage: TaskResourceUsageV1 | undefined,
  label: string,
  t: ReturnType<typeof useI18n>["t"],
): string {
  return usage?.token_reporting === "partial"
    ? `${label} · ${t("workspace.resource.partial")}`
    : label;
}

function formatLatency(milliseconds: number): string {
  return milliseconds < 1_000
    ? `${formatCount(milliseconds)} ms`
    : `${(milliseconds / 1_000).toFixed(milliseconds % 1_000 === 0 ? 0 : 1)} s`;
}

function formatActiveDuration(
  milliseconds: number,
  t: ReturnType<typeof useI18n>["t"],
): string {
  const totalSeconds = Math.floor(milliseconds / 1_000);
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return t("workspace.resource.durationHms", { hours, minutes, seconds });
  }
  if (minutes > 0) {
    return t("workspace.resource.durationMs", { minutes, seconds });
  }
  return t("workspace.resource.durationSeconds", { seconds });
}

function cacheValue(usage: TaskResourceUsageV1 | undefined): string {
  if (
    usage?.cache_hits === null ||
    usage?.cache_eligible_lookups === null ||
    usage === undefined ||
    usage.cache_eligible_lookups === 0
  ) return "—";
  return `${String(Math.round(
    (usage.cache_hits / usage.cache_eligible_lookups) * 100,
  ))}%`;
}

function cacheTitle(
  usage: TaskResourceUsageV1 | undefined,
  t: ReturnType<typeof useI18n>["t"],
): string {
  const label = t("workspace.resource.cacheRate");
  return usage?.cache_hits !== null && usage?.cache_eligible_lookups !== null &&
      usage !== undefined && usage.cache_eligible_lookups > 0
    ? `${label} · ${String(usage.cache_hits)}/${String(usage.cache_eligible_lookups)}`
    : label;
}
