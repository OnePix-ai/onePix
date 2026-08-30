import {
  ipcChannels,
  ipcContract,
  libraryApprovalIdSchema,
  libraryUtilityCommandSchema,
  libraryUtilityEventSchema,
  rendererLibraryAuditSchema,
  rendererLibraryDetailSchema,
  rendererLibraryDraftSchema,
  rendererLibraryListQuerySchema,
  rendererLibraryMutationRequestSchema,
  rendererLibraryMutationResultSchema,
  rendererLibraryPageSchema,
  rendererPendingLibraryApprovalSchema,
  rendererLibrarySummarySchema,
} from "@onepix/contracts";
import { describe, expect, it } from "vitest";

const TIMESTAMP = "2026-08-12T09:00:00.000Z";
const DIGEST = "a".repeat(64);
const GLOBAL_SCOPE = { kind: "global" as const };

function memoryRecord() {
  return {
    content: "Keep responses concise.",
    created_at: TIMESTAMP,
    id: "memory.preferences",
    kind: "memory" as const,
    name: "Preferences",
    origin: "human-created" as const,
    revision: 2,
    schema_version: 1 as const,
    scope: GLOBAL_SCOPE,
    status: "active" as const,
    updated_at: TIMESTAMP,
  };
}

function summary() {
  return {
    display_name: "Preferences",
    id: "memory.preferences",
    kind: "memory" as const,
    origin: "human-created" as const,
    revision: 2,
    schema_version: 1 as const,
    scope: GLOBAL_SCOPE,
    status: "active" as const,
    updated_at: TIMESTAMP,
  };
}

function audit() {
  return {
    action: "upsert" as const,
    actor: "human" as const,
    previous_digest: DIGEST,
    result: "applied" as const,
    resulting_digest: DIGEST,
    schema_version: 1 as const,
    timestamp: TIMESTAMP,
  };
}

describe("Renderer library contracts", () => {
  it("accepts only bounded strict list queries", () => {
    expect(rendererLibraryListQuerySchema.parse({
      kind: "knowledge",
      limit: 100,
      offset: 0,
      origin: "packaged",
      scope: GLOBAL_SCOPE,
      search: "story",
      status: "active",
    })).toEqual({
      kind: "knowledge",
      limit: 100,
      offset: 0,
      origin: "packaged",
      scope: GLOBAL_SCOPE,
      search: "story",
      status: "active",
    });
    expect(rendererLibraryListQuerySchema.safeParse({
      kind: "memory",
      limit: 101,
      offset: 0,
    }).success).toBe(false);
    expect(rendererLibraryListQuerySchema.safeParse({
      kind: "memory",
      limit: 20,
      namespace: "managed-library-records",
      offset: 0,
    }).success).toBe(false);
  });

  it("uses a strict discriminated draft union and excludes transport authority", () => {
    const drafts = [
      {
        content: "Remember the selected language.",
        kind: "memory",
        name: "Language",
        scope: GLOBAL_SCOPE,
      },
      {
        description: "Reviewed guidance",
        display_name: "Storytelling",
        kind: "knowledge-collection",
        packaged_ref: { id: "knowledge.storytelling", version: "1.0.0" },
        scope: GLOBAL_SCOPE,
        version: "1.0.0",
      },
      {
        collection_id: "knowledge.storytelling",
        content: "Open with a concrete visual beat.",
        display_name: "Opening beats",
        kind: "knowledge-document",
        scope: GLOBAL_SCOPE,
      },
      {
        kind: "skill",
        manifest: {
          allowed_tools: [],
          execution: {
            allowed_commands: [{ id: "library.read", version: "1.0.0" }],
            completion_artifact_kinds: ["configuration-receipt"],
            max_retries: 0,
            max_turns: 1,
            worker_role: "story-review-worker",
          },
          id: "story-review",
          input_schema: { additionalProperties: false, properties: {}, type: "object" },
          instructions: "Review the story structure.",
          output_schema: { additionalProperties: false, properties: {}, type: "object" },
          schema_version: 1,
          version: "1.0.0",
        },
        scope: GLOBAL_SCOPE,
      },
    ];
    for (const draft of drafts) {
      expect(rendererLibraryDraftSchema.safeParse(draft).success).toBe(true);
    }
    for (const forbidden of [
      { actor: "human" },
      { approval_id: "library_approval_hidden" },
      { origin: "human-created" },
      { path: "/Users/private/library.json" },
      { revision: 4 },
      { root: "/Users/private" },
      { updated_at: TIMESTAMP },
    ]) {
      expect(rendererLibraryDraftSchema.safeParse({
        content: "safe",
        kind: "memory",
        name: "Safe",
        scope: GLOBAL_SCOPE,
        ...forbidden,
      }).success).toBe(false);
    }
    expect(rendererLibraryDraftSchema.safeParse({
      description: "unsafe packaged reference",
      display_name: "Unsafe",
      kind: "knowledge-collection",
      packaged_ref: {
        id: "/Users/private/managed-library-records",
        version: "1.0.0",
      },
      scope: GLOBAL_SCOPE,
      version: "1.0.0",
    }).success).toBe(false);
    expect(rendererLibraryDraftSchema.safeParse({
      kind: "skill",
      manifest: {
        allowed_tools: [],
        id: "unsafe-skill",
        input_schema: { additionalProperties: false, properties: {}, type: "object" },
        instructions: "Unsafe packaged reference.",
        output_schema: { additionalProperties: false, properties: {}, type: "object" },
        schema_version: 1,
        version: "1.0.0",
      },
      packaged_ref: {
        id: "/Users/private/managed-library-records",
        version: "1.0.0",
      },
      scope: GLOBAL_SCOPE,
    }).success).toBe(false);
    expect(rendererLibraryDraftSchema.safeParse({
      description: "oversized version",
      display_name: "Oversized",
      kind: "knowledge-collection",
      scope: GLOBAL_SCOPE,
      version: `1.0.0-${"a".repeat(256)}`,
    }).success).toBe(false);
  });

  it("requires operation-specific mutation shapes without actor or approval proof", () => {
    const base = {
      expected_revision: 2,
      record_id: "memory.preferences",
      schema_version: 1,
    };
    expect(rendererLibraryMutationRequestSchema.safeParse({
      ...base,
      operation: "upsert",
      record: {
        content: "Keep responses concise.",
        kind: "memory",
        name: "Preferences",
        scope: GLOBAL_SCOPE,
      },
    }).success).toBe(true);
    for (const operation of ["activate", "delete", "disable", "restore"] as const) {
      expect(rendererLibraryMutationRequestSchema.safeParse({ ...base, operation }).success)
        .toBe(true);
      expect(rendererLibraryMutationRequestSchema.safeParse({
        ...base,
        operation,
        record: {
          content: "not accepted",
          kind: "memory",
          name: "Unexpected",
          scope: GLOBAL_SCOPE,
        },
      }).success).toBe(false);
    }
    expect(rendererLibraryMutationRequestSchema.safeParse({
      ...base,
      actor: "human",
      operation: "delete",
    }).success).toBe(false);
    expect(rendererLibraryMutationRequestSchema.safeParse({
      ...base,
      approval_id: "library_approval_hidden",
      operation: "delete",
    }).success).toBe(false);
  });

  it("projects bounded summaries, safe details, stable issues, and body-free audit", () => {
    expect(rendererLibrarySummarySchema.parse(summary())).toEqual(summary());
    expect(rendererLibraryPageSchema.parse({
      items: [summary()],
      schema_version: 1,
      total: 1,
    })).toMatchObject({ total: 1 });
    expect(rendererLibraryDetailSchema.parse({
      audit: [audit()],
      record: memoryRecord(),
      schema_version: 1,
    })).toMatchObject({ record: { id: "memory.preferences" } });
    expect(rendererLibraryAuditSchema.safeParse({
      ...audit(),
      raw_record: memoryRecord(),
    }).success).toBe(false);
    expect(rendererLibraryAuditSchema.safeParse({
      ...audit(),
      namespace: "managed-library-audit",
    }).success).toBe(false);
    expect(rendererLibraryDetailSchema.safeParse({
      audit: [audit()],
      record: { ...memoryRecord(), absolute_path: "/Users/private/value" },
      schema_version: 1,
    }).success).toBe(false);

    const unsafePackagedCollection = {
      created_at: TIMESTAMP,
      description: "unsafe",
      display_name: "Unsafe",
      id: "knowledge.unsafe",
      kind: "knowledge-collection" as const,
      origin: "packaged" as const,
      packaged_ref: {
        id: "/Users/private/managed-library-records",
        version: "1.0.0",
      },
      revision: 0,
      schema_version: 1 as const,
      scope: GLOBAL_SCOPE,
      status: "active" as const,
      updated_at: TIMESTAMP,
      version: "1.0.0",
    };
    const safePackagedCollection = {
      ...unsafePackagedCollection,
      packaged_ref: { id: "knowledge.unsafe", version: "1.0.0" },
    };
    expect(rendererLibraryDetailSchema.safeParse({
      audit: [],
      record: safePackagedCollection,
      schema_version: 1,
    }).success).toBe(true);
    expect(rendererLibraryMutationResultSchema.safeParse({
      record: safePackagedCollection,
      schema_version: 1,
      status: "applied",
    }).success).toBe(true);
    expect(rendererLibraryDetailSchema.safeParse({
      audit: [],
      record: unsafePackagedCollection,
      schema_version: 1,
    }).success).toBe(false);
    expect(rendererLibraryMutationResultSchema.safeParse({
      record: unsafePackagedCollection,
      schema_version: 1,
      status: "applied",
    }).success).toBe(false);
    expect(rendererLibrarySummarySchema.safeParse({
      ...summary(),
      version: `1.0.0-${"a".repeat(256)}`,
    }).success).toBe(false);
    expect(rendererLibrarySummarySchema.parse({
      ...summary(),
      display_name: "Story review",
      id: "skill.story-review",
      kind: "skill",
      skill_reference: { id: "story-review", version: "1.0.0" },
      version: "1.0.0",
    })).toMatchObject({
      id: "skill.story-review",
      skill_reference: { id: "story-review", version: "1.0.0" },
    });
    expect(rendererLibrarySummarySchema.safeParse({
      ...summary(),
      id: "skill.story-review",
      kind: "skill",
      version: "1.0.0",
    }).success).toBe(false);
    expect(rendererLibrarySummarySchema.safeParse({
      ...summary(),
      skill_reference: { id: "memory-invalid", version: "1.0.0" },
    }).success).toBe(false);

    const invalidSkill = {
      created_at: TIMESTAMP,
      id: "skill.story-review",
      kind: "skill" as const,
      definition: {
        kind: "manifest-v1",
        manifest: {
          allowed_tools: [],
          execution: {
            allowed_commands: [{ id: "library.read", version: "1.0.0" }],
            completion_artifact_kinds: ["configuration-receipt"],
            max_retries: 0,
            max_turns: 1,
            worker_role: "story-review-worker",
          },
          id: "story-review",
          input_schema: { additionalProperties: false, properties: {}, type: "object" },
          instructions: "Review the story structure.",
          output_schema: { additionalProperties: false, properties: {}, type: "object" },
          schema_version: 1 as const,
          version: "1.0.0",
        },
      },
      origin: "human-created" as const,
      revision: 0,
      schema_version: 1 as const,
      scope: GLOBAL_SCOPE,
      status: "invalid" as const,
      updated_at: TIMESTAMP,
      validation_issues: ["skill.unknown_tool"],
    };
    expect(rendererLibraryMutationResultSchema.safeParse({
      issues: ["skill.unknown_tool"],
      record: invalidSkill,
      schema_version: 1,
      status: "invalid",
    }).success).toBe(true);
    expect(rendererLibraryMutationResultSchema.safeParse({
      issues: ["/Users/private/tool failed: Bearer secret"],
      record: { ...invalidSkill, validation_issues: ["/Users/private/tool failed"] },
      schema_version: 1,
      status: "invalid",
    }).success).toBe(false);
  });
});

describe("library IPC and Utility envelopes", () => {
  it("registers all seven strict human IPC routes", () => {
    expect(ipcChannels).toMatchObject({
      libraryApprove: "library:approve",
      libraryDeny: "library:deny",
      libraryGet: "library:get",
      libraryHistory: "library:history",
      libraryList: "library:list",
      libraryMutate: "library:mutate",
      libraryPending: "library:pending",
    });
    expect(ipcContract["library:list"].request.safeParse({
      kind: "memory",
      limit: 20,
      offset: 0,
    }).success).toBe(true);
    expect(ipcContract["library:get"].request.safeParse({
      record_id: "memory.preferences",
      path: "/Users/private",
    }).success).toBe(false);
    expect(ipcContract["library:approve"].request.safeParse({
      approval_id: "library_approval_request",
      actor: "human",
    }).success).toBe(false);
    expect(ipcContract["library:pending"].request.safeParse({}).success).toBe(true);
    expect(ipcContract["library:pending"].request.safeParse({ limit: 101 }).success)
      .toBe(false);
  });

  it("projects pending approvals without bodies, paths, namespaces, or audit internals", () => {
    const pending = {
      actor: "agent",
      approval_id: "approval.preference",
      created_at: TIMESTAMP,
      expected_revision: 2,
      expires_at: "2026-08-12T10:00:00.000Z",
      operation: "delete",
      record_id: "memory.preferences",
      schema_version: 1,
    };
    expect(rendererPendingLibraryApprovalSchema.parse(pending)).toEqual(pending);
    expect(rendererPendingLibraryApprovalSchema.safeParse({
      ...pending,
      content: "private body",
    }).success).toBe(false);
    expect(rendererPendingLibraryApprovalSchema.safeParse({
      ...pending,
      root_path: "/Users/private",
    }).success).toBe(false);
  });

  it("defines correlated strict Utility commands and sanitized events", () => {
    const metadata = {
      request_id: `library_request_${"a".repeat(26)}`,
      schema_version: 1,
      timestamp: TIMESTAMP,
    };
    expect(libraryUtilityCommandSchema.safeParse({
      ...metadata,
      query: { kind: "memory", limit: 20, offset: 0 },
      type: "library.list",
    }).success).toBe(true);
    expect(libraryUtilityCommandSchema.safeParse({
      ...metadata,
      type: "library.pending",
    }).success).toBe(true);
    expect(libraryUtilityEventSchema.safeParse({
      ...metadata,
      approvals: [{
        actor: "agent",
        approval_id: "approval.preference",
        created_at: TIMESTAMP,
        expected_revision: 2,
        expires_at: "2026-08-12T10:00:00.000Z",
        operation: "delete",
        record_id: "memory.preferences",
        schema_version: 1,
      }],
      type: "library.pending-listed",
    }).success).toBe(true);
    expect(libraryUtilityCommandSchema.safeParse({
      ...metadata,
      approval_id: "library_approval_request",
      type: "library.approve",
    }).success).toBe(true);
    expect(libraryUtilityCommandSchema.safeParse({
      ...metadata,
      actor: "human",
      request: {
        expected_revision: 2,
        operation: "delete",
        record_id: "memory.preferences",
        schema_version: 1,
      },
      type: "library.mutate",
    }).success).toBe(false);
    expect(libraryUtilityEventSchema.safeParse({
      ...metadata,
      error: { code: "STORAGE_FAILED", retryable: true },
      operation: "list",
      type: "library.failed",
    }).success).toBe(true);
    expect(libraryUtilityEventSchema.safeParse({
      ...metadata,
      error: {
        code: "STORAGE_FAILED",
        message: "Failed at /Users/private/managed-library-records",
        retryable: true,
      },
      operation: "list",
      type: "library.failed",
    }).success).toBe(false);
    expect(libraryApprovalIdSchema.safeParse("/Users/private/approval").success)
      .toBe(false);
  });
});
