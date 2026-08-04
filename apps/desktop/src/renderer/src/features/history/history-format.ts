import type {
  HistoryFactV1,
  HistoryTaskSummaryV1,
} from "@onepix/contracts";

const MAX_VALUE_CODE_POINTS = 256;
const PIPELINE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  "action-transfer": "Action Transfer",
  "asset-based": "Asset-based Video",
  "digital-human": "Digital Human",
  "image-to-video": "Image to Video",
  "legacy-history": "Legacy Video",
  standard: "Standard Video",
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
});

export function formatHistoryTimestamp(value: string | null): string {
  if (value === null) return "Unavailable";
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "Unavailable";
  return `${new Date(timestamp).toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

export function formatHistoryDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return "Unavailable";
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

export function formatHistoryValue(value: HistoryFactV1["value"]): string {
  const serialized = JSON.stringify(sortJsonValue(value));
  if (serialized === undefined) return "Unavailable";
  const codePoints = [...serialized];
  if (codePoints.length <= MAX_VALUE_CODE_POINTS) return serialized;
  return `${codePoints.slice(0, MAX_VALUE_CODE_POINTS - 3).join("")}...`;
}

export function historyPipelineLabel(pipelineId: string): string {
  return PIPELINE_LABELS[pipelineId] ??
    (/^[a-z][a-z0-9.-]{0,63}$/u.test(pipelineId)
      ? pipelineId
      : "Unknown pipeline");
}

export function historyStatusLabel(
  status: HistoryTaskSummaryV1["status"],
): string {
  return STATUS_LABELS[status];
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
