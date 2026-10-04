import type {
  HistoryFactV1,
  HistoryTaskSummaryV1,
} from "@onepix/contracts";

import type { MessageKey, Translate } from "../../localization/core.js";

const MAX_VALUE_CODE_POINTS = 256;
const PIPELINE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  "action-transfer": "Action Transfer",
  "asset-based": "Asset-based Video",
  "digital-human": "Digital Human",
  "image-to-video": "Image to Video",
  "legacy-history": "Legacy Video",
  standard: "Standard Video",
});
const PIPELINE_KEYS: Readonly<Record<string, MessageKey>> = Object.freeze({
  "action-transfer": "history.pipeline.actionTransfer",
  "asset-based": "history.pipeline.assetBased",
  "digital-human": "history.pipeline.digitalHuman",
  "image-to-video": "history.pipeline.imageToVideo",
  "legacy-history": "history.pipeline.legacy",
  standard: "history.pipeline.standard",
});
const STATUS_LABELS: Readonly<
  Record<HistoryTaskSummaryV1["status"], string>
> = Object.freeze({
  cancelled: "Cancelled",
  completed: "Completed",
  failed: "Failed",
  interrupted: "Interrupted",
  pending: "Pending",
  running: "Running",
  awaiting_review: "Awaiting review",
});
const STATUS_KEYS: Readonly<
  Record<HistoryTaskSummaryV1["status"], MessageKey>
> = Object.freeze({
  cancelled: "history.status.cancelled",
  completed: "history.status.completed",
  failed: "history.status.failed",
  interrupted: "history.status.interrupted",
  pending: "history.status.pending",
  running: "history.status.running",
  awaiting_review: "history.status.awaitingReview",
});

export function formatHistoryTimestamp(
  value: string | null,
  unavailable = "Unavailable",
): string {
  if (value === null) return unavailable;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return unavailable;
  return `${new Date(timestamp).toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

export function formatHistoryDuration(
  seconds: number | null,
  unavailable = "Unavailable",
): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return unavailable;
  }
  const totalSeconds = Math.round(seconds);
  if (totalSeconds < 60) return `${String(totalSeconds)}s`;
  if (totalSeconds < 3_600) {
    const minutes = Math.floor(totalSeconds / 60);
    const remainder = totalSeconds % 60;
    return remainder === 0
      ? `${String(minutes)}m`
      : `${String(minutes)}m ${String(remainder)}s`;
  }
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  return minutes === 0
    ? `${String(hours)}h`
    : `${String(hours)}h ${String(minutes)}m`;
}

export function formatHistoryValue(
  value: HistoryFactV1["value"],
  unavailable = "Unavailable",
): string {
  const serialized = JSON.stringify(sortJsonValue(value));
  if (serialized === undefined) return unavailable;
  const codePoints = [...serialized];
  if (codePoints.length <= MAX_VALUE_CODE_POINTS) return serialized;
  return `${codePoints.slice(0, MAX_VALUE_CODE_POINTS - 3).join("")}...`;
}

export function historyPipelineLabel(
  pipelineId: string,
  translate?: Translate,
): string {
  const label = PIPELINE_LABELS[pipelineId];
  if (label !== undefined) {
    const key = PIPELINE_KEYS[pipelineId]!;
    return translate === undefined ? label : translate(key);
  }
  return /^[a-z][a-z0-9.-]{0,63}$/u.test(pipelineId)
    ? pipelineId
    : translate?.("history.pipeline.unknown") ?? "Unknown pipeline";
}

export function historyStatusLabel(
  status: HistoryTaskSummaryV1["status"],
  translate?: Translate,
): string {
  return translate?.(STATUS_KEYS[status]) ?? STATUS_LABELS[status];
}

function sortJsonValue(value: HistoryFactV1["value"]): unknown {
  if (Array.isArray(value)) return value.map(sortJsonValue);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, child]) => [key, sortJsonValue(child)]),
  );
}
