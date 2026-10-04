import { describe, expect, it } from "vitest";

import {
  historyDeleteResultSchema,
  historyDetailSchema,
  historyExportResultSchema,
  historyFrameSummarySchema,
  historyImportResultSchema,
  historyListQuerySchema,
  historyMediaRefSchema,
  historyPageSchema,
  historyTaskSummarySchema,
  historyVideoSaveResultSchema,
} from "../src/history.js";

const NOW = "2026-08-04T08:00:00.000Z";
const LATER = "2026-08-04T08:01:00.000Z";
const TASK_ID = "task_history_contract";
const PROJECT_ID = "project_01k00000000000000000000000";
const DIGEST = "a".repeat(64);

const SUMMARY = {
  completed_at: LATER,
  created_at: NOW,
  diagnostic_code: null,
  duration_seconds: 12.5,
  export_available: true,
  frame_count: 2,
  has_final_video: true,
  persistence_warning: false,
  pipeline_id: "standard",
  resumable: false,
  schema_version: 1 as const,
  status: "completed" as const,
  task_id: TASK_ID,
  title: "A safe history title",
  updated_at: LATER,
};

const MEDIA = {
  digest: DIGEST,
  expires_at: "2026-08-04T08:05:00.000Z",
  id: "history_media_01j00000000000000000000000",
  media_type: "video/mp4" as const,
  purpose: "final_playback" as const,
  schema_version: 1 as const,
  size: 512,
  task_id: TASK_ID,
  url:
    `onepix-media://history_media_01j00000000000000000000000/${DIGEST}.mp4`,
};

describe("desktop history contracts", () => {
  it("normalizes bounded list queries and accepts every stable sort", () => {
    expect(historyListQuerySchema.parse({ schema_version: 1 })).toEqual({
      page: 1,
      page_size: 20,
      schema_version: 1,
      sort: "created_desc",
    });

    for (const sort of [
      "created_desc",
      "created_asc",
      "updated_desc",
      "updated_asc",
    ] as const) {
      expect(historyListQuerySchema.parse({ schema_version: 1, sort }).sort)
        .toBe(sort);
    }

    expect(() => historyListQuerySchema.parse({
      page: 1_000_001,
      schema_version: 1,
    })).toThrow();
    expect(() => historyListQuerySchema.parse({
      schema_version: 1,
      search: "x".repeat(129),
    })).toThrow();
    expect(historyListQuerySchema.parse({
      schema_version: 1,
      search: "😀".repeat(128),
    }).search).toBe("😀".repeat(128));
    expect(() => historyListQuerySchema.parse({
      schema_version: 1,
      search: "😀".repeat(129),
    })).toThrow();
    expect(() => historyListQuerySchema.parse({
      schema_version: 1,
      unexpected: true,
    })).toThrow();
  });

  it("accepts only renderer-safe summary text", () => {
    expect(historyTaskSummarySchema.parse(SUMMARY)).toEqual(SUMMARY);

    for (const title of [
      "/Users/example/task",
      "C:\\Users\\example\\task",
      "https://signed.example/final.mp4?token=secret",
      "authorization: Bearer secret",
    ]) {
      expect(() => historyTaskSummarySchema.parse({ ...SUMMARY, title })).toThrow();
    }
    expect(() => historyTaskSummarySchema.parse({
      ...SUMMARY,
      private_path: "/private/task",
    })).toThrow();
    expect(() => historyTaskSummarySchema.parse({
      ...SUMMARY,
      title: "Result stored at /private/task/final.mp4",
    })).toThrow();
  });

  it("accepts optional project membership without changing legacy summaries", () => {
    expect(historyTaskSummarySchema.parse(SUMMARY)).not.toHaveProperty("project_id");
    expect(historyTaskSummarySchema.parse({
      ...SUMMARY,
      project_id: PROJECT_ID,
    })).toMatchObject({ project_id: PROJECT_ID });
    expect(() => historyTaskSummarySchema.parse({
      ...SUMMARY,
      project_id: "/private/project",
    })).toThrow();
  });

  it("compares timestamp instants instead of their offset spelling", () => {
    expect(historyTaskSummarySchema.parse({
      ...SUMMARY,
      completed_at: "2026-08-04T02:30:00.000Z",
      created_at: "2026-08-04T09:00:00.000+08:00",
      updated_at: "2026-08-04T02:00:00.000Z",
    })).toMatchObject({ status: "completed" });
  });

  it("keeps global status counts independent from filtered page totals", () => {
    const page = {
      items: [SUMMARY],
      page: 1,
      page_size: 20,
      schema_version: 1 as const,
      stats: {
        cancelled: 0,
        completed: 1,
        failed: 0,
        interrupted: 0,
        pending: 0,
        running: 0,
        schema_version: 1 as const,
        total: 1,
      },
      total: 1,
      total_pages: 1,
    };

    expect(historyPageSchema.parse(page)).toEqual(page);
    expect(historyPageSchema.parse({
      ...page,
      stats: { ...page.stats, failed: 1, total: 2 },
    })).toEqual({
      ...page,
      stats: { ...page.stats, failed: 1, total: 2 },
    });
    expect(() => historyPageSchema.parse({ ...page, total_pages: 2 })).toThrow();
    expect(() => historyPageSchema.parse({
      ...page,
      items: Array.from({ length: 21 }, () => SUMMARY),
    })).toThrow();
  });

  it("binds media URLs to their opaque identity and exact media type", () => {
    expect(historyMediaRefSchema.parse(MEDIA)).toEqual(MEDIA);
    expect(() => historyMediaRefSchema.parse({
      ...MEDIA,
      url: `onepix-media://history_media_01j00000000000000000000000/${DIGEST}.png`,
    })).toThrow();
    expect(() => historyMediaRefSchema.parse({
      ...MEDIA,
      url: "/private/final.mp4",
    })).toThrow();
    const frameVideoId = "history_media_01j00000000000000000000001";
    expect(historyMediaRefSchema.parse({
      ...MEDIA,
      id: frameVideoId,
      purpose: "frame_preview",
      url: `onepix-media://${frameVideoId}/${DIGEST}.mp4`,
    }).purpose).toBe("frame_preview");
    expect(historyMediaRefSchema.safeParse({
      ...MEDIA,
      id: frameVideoId,
      media_type: "image/png",
      url: `onepix-media://${frameVideoId}/${DIGEST}.png`,
    }).success).toBe(false);
    const frameVideo = historyMediaRefSchema.parse({
      ...MEDIA,
      id: frameVideoId,
      purpose: "frame_preview",
      url: `onepix-media://${frameVideoId}/${DIGEST}.mp4`,
    });
    expect(historyFrameSummarySchema.safeParse({
      duration_seconds: 1,
      index: 0,
      media: frameVideo,
      media_kind: "image",
      narration: "Video preview",
      schema_version: 1,
    }).success).toBe(false);
  });

  it("requires detail frames to be strictly index ordered and safely projected", () => {
    const detail = {
      delete_eligible: true,
      export_eligible: true,
      facts: [{
        key: "source_kind",
        label: "Source",
        value: "generated",
      }],
      final_media: MEDIA,
      frames: [
        {
          duration_seconds: 5,
          index: 0,
          media_kind: "image" as const,
          narration: "Opening",
          schema_version: 1 as const,
        },
        {
          duration_seconds: 7.5,
          index: 2,
          media_kind: "video" as const,
          narration: "Closing",
          schema_version: 1 as const,
        },
      ],
      schema_version: 1 as const,
      summary: SUMMARY,
      terminal_diagnostic: null,
      warnings: ["One artifact is unavailable"],
    };

    expect(historyDetailSchema.parse(detail)).toEqual(detail);
    expect(() => historyDetailSchema.parse({
      ...detail,
      frames: [...detail.frames].reverse(),
    })).toThrow();
    expect(() => historyDetailSchema.parse({
      ...detail,
      facts: [{ key: "credential", label: "Credential", value: "secret" }],
    })).toThrow();
  });

  it("checks import item totals and keeps mutation results path-free", () => {
    const imported = {
      counts: {
        already_imported: 1,
        conflict: 1,
        imported: 1,
        invalid: 1,
        total: 4,
      },
      items: [
        { status: "imported" as const, task_id: "task_imported" },
        { status: "already_imported" as const, task_id: "task_existing" },
        { status: "conflict" as const, task_id: "task_conflict" },
        { diagnostic_code: "STORAGE_FAILED" as const, status: "invalid" as const, task_id: null },
      ],
      schema_version: 1 as const,
      status: "completed" as const,
    };

    expect(historyImportResultSchema.parse(imported)).toEqual(imported);
    expect(() => historyImportResultSchema.parse({
      ...imported,
      counts: { ...imported.counts, total: 5 },
    })).toThrow();
    expect(() => historyImportResultSchema.parse({
      ...imported,
      source_path: "/private/legacy",
    })).toThrow();
    expect(historyImportResultSchema.parse({
      schema_version: 1,
      status: "cancelled",
    })).toEqual({ schema_version: 1, status: "cancelled" });
  });

  it("uses exact cancelled/exported/deleted result discriminants", () => {
    expect(historyExportResultSchema.parse({
      schema_version: 1,
      status: "cancelled",
    })).toEqual({ schema_version: 1, status: "cancelled" });
    expect(historyExportResultSchema.parse({
      display_name: "task_history_contract.zip",
      schema_version: 1,
      status: "exported",
    })).toMatchObject({ status: "exported" });
    expect(() => historyExportResultSchema.parse({
      display_name: "/private/task.zip",
      schema_version: 1,
      status: "exported",
    })).toThrow();

    for (const status of ["cancelled", "deleted"] as const) {
      expect(historyDeleteResultSchema.parse({
        schema_version: 1,
        status,
        task_id: TASK_ID,
      })).toMatchObject({ status, task_id: TASK_ID });
    }

    expect(historyVideoSaveResultSchema.parse({
      display_name: "task_history_contract.mp4",
      schema_version: 1,
      status: "saved",
    })).toEqual({
      display_name: "task_history_contract.mp4",
      schema_version: 1,
      status: "saved",
    });
    expect(historyVideoSaveResultSchema.parse({
      schema_version: 1,
      status: "cancelled",
    })).toEqual({ schema_version: 1, status: "cancelled" });
    expect(historyVideoSaveResultSchema.safeParse({
      destination_path: "/private/task_history_contract.mp4",
      display_name: "task_history_contract.mp4",
      schema_version: 1,
      status: "saved",
    }).success).toBe(false);
  });
});
