import {
  type CloudTaskSummaryV1,
  cloudDownloadRequestSchema,
  cloudDownloadResultSchema,
  historyUtilityDetailSchema,
  historyDeleteResultSchema,
  historyExportGrantSchema,
  historyExportResultSchema,
  historyListQuerySchema,
  historyPageSchema,
  historyVideoSaveGrantSchema,
  historyVideoSaveResultSchema,
  type HistoryDeleteResultV1,
  type HistoryExportGrantV1,
  type HistoryExportResultV1,
  type HistoryListQueryV1,
  type HistoryPageV1,
  type HistoryStatusCountsV1,
  type HistoryTaskSummaryV1,
  type HistoryUtilityDetailV1,
  type HistoryVideoSaveGrantV1,
  type CloudDownloadRequestV1,
  type CloudDownloadResultV1,
  type HistoryVideoSaveResultV1,
} from "@onepix/contracts";
import type {
  ProjectId,
  TaskId,
  TaskResourceUsageV1,
  TaskRunV1,
  TaskWorkspaceRecordV1,
} from "@onepix/domain";
import type {
  HistoryReconcileResult,
  HistoryStoredBundle,
  StoredProjectV1,
} from "@onepix/persistence";

import {
  projectCloudTasks,
  projectHistoryBundle,
  projectUnavailableHistorySummary,
  type HistoryProjectionContext,
} from "./project-history.js";

const PROJECTION_CONCURRENCY = 8;

export interface DesktopHistoryRepository {
  reconcile(signal: AbortSignal): Promise<HistoryReconcileResult>;
  listRuns(signal?: AbortSignal): Promise<readonly TaskRunV1[]>;
  load(taskId: TaskId): Promise<HistoryStoredBundle | undefined>;
}

export interface DesktopHistoryService {
  recoverDownload(input: CloudDownloadRequestV1, signal: AbortSignal): Promise<CloudDownloadResultV1>;
  deleteTask(taskId: TaskId, signal: AbortSignal): Promise<HistoryDeleteResultV1>;
  reconcile(signal: AbortSignal): Promise<HistoryReconcileResult>;
  list(
    query: HistoryListQueryV1,
    signal: AbortSignal,
  ): Promise<HistoryPageV1>;
  get(taskId: TaskId, signal: AbortSignal): Promise<HistoryUtilityDetailV1>;
  exportTask(
    grant: HistoryExportGrantV1,
    signal: AbortSignal,
  ): Promise<HistoryExportResultV1>;
  saveVideo(
    grant: HistoryVideoSaveGrantV1,
    signal: AbortSignal,
  ): Promise<HistoryVideoSaveResultV1>;
}

export interface DesktopHistoryExporter {
  export(
    grant: HistoryExportGrantV1,
    signal: AbortSignal,
  ): Promise<HistoryExportResultV1>;
}

export interface DesktopHistoryDeleter {
  cleanupTrash(signal: AbortSignal): Promise<unknown>;
  delete(taskId: TaskId, signal: AbortSignal): Promise<unknown>;
}

export interface DesktopHistoryVideoSaver {
  save(
    grant: HistoryVideoSaveGrantV1,
    signal: AbortSignal,
  ): Promise<HistoryVideoSaveResultV1>;
}

export interface HistoryWorkspaceReader {
  load(taskId: TaskId): Promise<TaskWorkspaceRecordV1 | undefined>;
}

export interface HistoryProjectReader {
  get(projectId: ProjectId): Promise<StoredProjectV1 | undefined>;
}

export interface HistoryResourceUsageReader {
  load(taskId: TaskId): Promise<TaskResourceUsageV1 | undefined>;
}

export interface DesktopHistoryProjectionReaders {
  readonly cloudTasks?: {
    list(taskId: TaskId, signal: AbortSignal): Promise<CloudTaskSummaryV1[]>;
    recover(input: CloudDownloadRequestV1, signal: AbortSignal): Promise<CloudDownloadResultV1>;
  };
  readonly projects?: HistoryProjectReader;
  readonly resourceUsage?: HistoryResourceUsageReader;
  readonly workspaces?: HistoryWorkspaceReader;
  readonly seriesSupplement?: (taskId: TaskId, signal: AbortSignal) => Promise<boolean>;
}

export function createDesktopHistoryService(
  repository: DesktopHistoryRepository,
  exporter?: DesktopHistoryExporter,
  deleter?: DesktopHistoryDeleter,
  videoSaver?: DesktopHistoryVideoSaver,
  readers: DesktopHistoryProjectionReaders = {},
): DesktopHistoryService {
  const service: DesktopHistoryService = {
    async reconcile(signal) {
      await deleter?.cleanupTrash(signal);
      signal.throwIfAborted();
      return repository.reconcile(signal);
    },
    async list(queryValue, signal) {
      const query = historyListQuerySchema.parse(queryValue);
      signal.throwIfAborted();
      const runs = await repository.listRuns(signal);
      const projected = await projectSummaries(repository, runs, readers, signal);
      const search = query.search?.toLocaleLowerCase("en-US");
      const filtered = projected.filter((summary) =>
        groupMatches(summary, query.group) &&
        (query.pipeline_id === undefined ||
          summary.pipeline_id === query.pipeline_id) &&
        (query.status === undefined || summary.status === query.status) &&
        (search === undefined || [summary.title, summary.task_id]
          .some((value) => value.toLocaleLowerCase("en-US").includes(search)))
      );
      filtered.sort(summaryComparator(query.sort));
      const total = filtered.length;
      const offset = (query.page - 1) * query.page_size;
      return historyPageSchema.parse({
        items: filtered.slice(offset, offset + query.page_size),
        page: query.page,
        page_size: query.page_size,
        schema_version: 1,
        stats: statusCounts(filtered),
        total,
        total_pages: total === 0 ? 0 : Math.ceil(total / query.page_size),
      });
    },
    async get(taskId, signal) {
      signal.throwIfAborted();
      const value = await repository.load(taskId);
      signal.throwIfAborted();
      if (value === undefined) {
        throw {
          code: "CONFIG_MISSING",
          message: "History task is unavailable",
          retryable: false,
        } as const;
      }
      try {
        const context = await resolveProjectionContext(taskId, readers, true);
        signal.throwIfAborted();
        const supplement = value.run.pipeline_id === "series-production" && value.run.status === "completed" &&
          await safeRead(() => readers.seriesSupplement?.(taskId, signal));
        signal.throwIfAborted();
        const base = projectHistoryBundle(value, { ...context, ...(supplement ? { series_supplement_available: true } : {}) });
        const cloudTasks = readers.cloudTasks;
        if (!cloudTasks) return base;
        const detail = await safeRead(async () => {
          const rows = await cloudTasks.list(taskId, signal);
          if (!rows.length) return base;
          const { allow_cloud_task_lookup: _lookup, ...detail } = base;
          return historyUtilityDetailSchema.parse({ ...detail, cloud_tasks: projectCloudTasks(value, rows) });
        });
        signal.throwIfAborted();
        return detail ?? base;
      } catch {
        throw {
          code: "STORAGE_FAILED",
          message: "History task data is unavailable",
          retryable: false,
        } as const;
      }
    },
    async exportTask(grantValue, signal) {
      const grant = historyExportGrantSchema.parse(grantValue);
      signal.throwIfAborted();
      if (exporter === undefined) {
        throw {
          code: "STORAGE_FAILED",
          message: "History export is unavailable",
          retryable: false,
        } as const;
      }
      const result = await exporter.export(grant, signal);
      signal.throwIfAborted();
      return historyExportResultSchema.parse(result);
    },
    async recoverDownload(input, signal) {
      signal.throwIfAborted();
      if (!readers.cloudTasks) throw { code: "CONFIG_MISSING", retryable: false };
      const request = cloudDownloadRequestSchema.parse(input);
      const result = cloudDownloadResultSchema.parse(await readers.cloudTasks.recover(request, signal));
      signal.throwIfAborted();
      if (result.task_id !== request.task_id ||
          ("cloud_task_key" in request && result.cloud_task_key !== request.cloud_task_key)) {
        throw { code: "STORAGE_FAILED", retryable: false };
      }
      return result;
    },
    async saveVideo(grantValue, signal) {
      const grant = historyVideoSaveGrantSchema.parse(grantValue);
      signal.throwIfAborted();
      if (videoSaver === undefined) {
        throw {
          code: "STORAGE_FAILED",
          message: "History video save is unavailable",
          retryable: false,
        } as const;
      }
      const result = await videoSaver.save(grant, signal);
      signal.throwIfAborted();
      return historyVideoSaveResultSchema.parse(result);
    },
    async deleteTask(taskId, signal) {
      signal.throwIfAborted();
      if (deleter === undefined) {
        throw {
          code: "STORAGE_FAILED",
          message: "History deletion is unavailable",
          retryable: false,
        } as const;
      }
      const result = await deleter.delete(taskId, signal);
      signal.throwIfAborted();
      return historyDeleteResultSchema.parse(result);
    },
  };
  return Object.freeze(service);
}

async function projectSummaries(
  repository: DesktopHistoryRepository,
  runs: readonly TaskRunV1[],
  readers: DesktopHistoryProjectionReaders,
  signal: AbortSignal,
): Promise<HistoryTaskSummaryV1[]> {
  const summaries: HistoryTaskSummaryV1[] = [];
  for (let offset = 0; offset < runs.length; offset += PROJECTION_CONCURRENCY) {
    signal.throwIfAborted();
    const chunk = runs.slice(offset, offset + PROJECTION_CONCURRENCY);
    summaries.push(...await Promise.all(chunk.map(async (run) => {
      try {
        const value = await repository.load(run.task_id);
        const context = await resolveProjectionContext(run.task_id, readers);
        return value === undefined
          ? projectUnavailableHistorySummary(run, context)
          : projectHistoryBundle(value, context).summary;
      } catch {
        return projectUnavailableHistorySummary(run);
      }
    })));
  }
  signal.throwIfAborted();
  return summaries;
}

async function resolveProjectionContext(
  taskId: TaskId,
  readers: DesktopHistoryProjectionReaders,
  includeResourceUsage = false,
): Promise<HistoryProjectionContext> {
  const workspaceReader = readers.workspaces;
  const workspace = await safeRead(() => workspaceReader?.load(taskId));
  const workspaceAvailable = workspaceReader === undefined
    ? undefined
    : workspace !== undefined;
  const usage = includeResourceUsage
    ? await safeRead(() => readers.resourceUsage?.load(taskId))
    : undefined;
  let projectId: ProjectId | undefined;
  let projectAvailable: boolean | undefined;
  if (workspace?.project_id !== undefined) {
    const project = await safeRead(() => readers.projects?.get(workspace.project_id!));
    projectAvailable = project !== undefined;
    if (project !== undefined) projectId = project.project_id;
  }
  return Object.freeze({
    ...(workspace === undefined ? {} : { display_title: workspace.display_title }),
    ...(projectAvailable === undefined ? {} : { project_available: projectAvailable }),
    ...(projectId === undefined ? {} : { project_id: projectId }),
    ...(usage === undefined ? {} : { resource_usage: usage }),
    ...(workspaceAvailable === undefined ? {} : { workspace_available: workspaceAvailable }),
  });
}

async function safeRead<T>(operation: () => Promise<T> | undefined): Promise<T | undefined> {
  try {
    return await operation();
  } catch {
    return undefined;
  }
}

function groupMatches(
  summary: HistoryTaskSummaryV1,
  group: HistoryListQueryV1["group"],
): boolean {
  if (group === undefined) return true;
  if (group.kind === "other") return summary.project_id === undefined;
  return summary.project_id === group.project_id;
}

function summaryComparator(
  sort: HistoryListQueryV1["sort"],
): (left: HistoryTaskSummaryV1, right: HistoryTaskSummaryV1) => number {
  const field = sort.startsWith("updated") ? "updated_at" : "created_at";
  const direction = sort.endsWith("desc") ? -1 : 1;
  return (left, right) => {
    const difference = instant(left[field]) - instant(right[field]);
    if (difference !== 0) return difference * direction;
    return left.task_id.localeCompare(right.task_id, "en-US");
  };
}

function instant(value: string): number {
  return Date.parse(/(?:Z|[+-][0-9]{2}:[0-9]{2})$/u.test(value)
    ? value
    : `${value}Z`);
}

function statusCounts(
  summaries: readonly HistoryTaskSummaryV1[],
): HistoryStatusCountsV1 {
  const counts: HistoryStatusCountsV1 = {
    cancelled: 0,
    completed: 0,
    failed: 0,
    interrupted: 0,
    pending: 0,
    running: 0,
    schema_version: 1,
    total: summaries.length,
  };
  for (const summary of summaries) {
    counts[summary.status] = (counts[summary.status] ?? 0) + 1;
  }
  return counts;
}
