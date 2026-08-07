import {
  historyDeleteResultSchema,
  historyExportGrantSchema,
  historyExportResultSchema,
  historyImportResultSchema,
  historyListQuerySchema,
  historyPageSchema,
  historyVideoSaveGrantSchema,
  historyVideoSaveResultSchema,
  legacyImportGrantSchema,
  type HistoryDeleteResultV1,
  type HistoryExportGrantV1,
  type HistoryExportResultV1,
  type HistoryImportResultV1,
  type HistoryListQueryV1,
  type HistoryPageV1,
  type HistoryStatusCountsV1,
  type HistoryTaskSummaryV1,
  type HistoryUtilityDetailV1,
  type HistoryVideoSaveGrantV1,
  type HistoryVideoSaveResultV1,
  type LegacyImportGrantV1,
} from "@onepix/contracts";
import type { TaskId, TaskRunV1 } from "@onepix/domain";
import type {
  HistoryReconcileResult,
  HistoryStoredBundle,
} from "@onepix/persistence";

import {
  projectHistoryBundle,
  projectUnavailableHistorySummary,
} from "./project-history.js";

const PROJECTION_CONCURRENCY = 8;

export interface DesktopHistoryRepository {
  reconcile(signal: AbortSignal): Promise<HistoryReconcileResult>;
  listRuns(): Promise<readonly TaskRunV1[]>;
  load(taskId: TaskId): Promise<HistoryStoredBundle | undefined>;
}

export interface DesktopHistoryService {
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
  importLegacy(
    grant: LegacyImportGrantV1,
    signal: AbortSignal,
  ): Promise<HistoryImportResultV1>;
  saveVideo(
    grant: HistoryVideoSaveGrantV1,
    signal: AbortSignal,
  ): Promise<HistoryVideoSaveResultV1>;
}

export interface DesktopHistoryImporter {
  importRoot(sourceRoot: string, signal: AbortSignal): Promise<unknown>;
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

export function createDesktopHistoryService(
  repository: DesktopHistoryRepository,
  importer?: DesktopHistoryImporter,
  exporter?: DesktopHistoryExporter,
  deleter?: DesktopHistoryDeleter,
  videoSaver?: DesktopHistoryVideoSaver,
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
      const runs = await repository.listRuns();
      const projected = await projectSummaries(repository, runs, signal);
      const search = query.search?.toLocaleLowerCase("en-US");
      const filtered = projected.filter((summary) =>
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
        stats: statusCounts(projected),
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
        return projectHistoryBundle(value);
      } catch {
        throw {
          code: "STORAGE_FAILED",
          message: "History task data is unavailable",
          retryable: false,
        } as const;
      }
    },
    async importLegacy(grantValue, signal) {
      const grant = legacyImportGrantSchema.parse(grantValue);
      signal.throwIfAborted();
      if (importer === undefined) {
        throw {
          code: "STORAGE_FAILED",
          message: "History import is unavailable",
          retryable: false,
        } as const;
      }
      const result = await importer.importRoot(grant.source_path, signal);
      signal.throwIfAborted();
      return historyImportResultSchema.parse(result);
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
  signal: AbortSignal,
): Promise<HistoryTaskSummaryV1[]> {
  const summaries: HistoryTaskSummaryV1[] = [];
  for (let offset = 0; offset < runs.length; offset += PROJECTION_CONCURRENCY) {
    signal.throwIfAborted();
    const chunk = runs.slice(offset, offset + PROJECTION_CONCURRENCY);
    summaries.push(...await Promise.all(chunk.map(async (run) => {
      try {
        const value = await repository.load(run.task_id);
        return value === undefined
          ? projectUnavailableHistorySummary(run)
          : projectHistoryBundle(value).summary;
      } catch {
        return projectUnavailableHistorySummary(run);
      }
    })));
  }
  signal.throwIfAborted();
  return summaries;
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
    counts[summary.status] += 1;
  }
  return counts;
}
