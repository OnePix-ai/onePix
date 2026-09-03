import { taskSessionSchema, type TaskSessionV1 } from "@onepix/domain";
import {
  managedSkillRecordSchema,
  type ManagedLibraryRecordV1,
} from "@onepix/library-management";
import type { DocumentStore, RetrievalDocumentV1 } from "@onepix/retrieval";
import { describe, expect, it } from "vitest";

import { loadTaskSessionConversationContext } from
  "../../src/utility/task-session/context.js";

const TASK_ID = `task_session_${"a".repeat(26)}` as const;

function session(overrides: Partial<TaskSessionV1> = {}): TaskSessionV1 {
  return taskSessionSchema.parse({
    agent_composition: {
      context_documents: [],
      model_overrides: { planning: null, schema_version: 2 },
      selected_skills: [],
    },
    agent_session_ids: [],
    created_at: "2026-09-02T00:00:00.000Z",
    display_title: "上下文测试",
    kind: "agent",
    output_policy: "global",
    phase: "draft",
    revision: 0,
    run_task_ids: [],
    schema_version: 1,
    task_session_id: TASK_ID,
    updated_at: "2026-09-02T00:00:00.000Z",
    ...overrides,
  });
}

function skillRecord(status: "active" | "disabled" = "active"): ManagedLibraryRecordV1 {
  return managedSkillRecordSchema.parse({
    created_at: "2026-09-02T00:00:00.000Z",
    definition: {
      kind: "manifest-v1",
      manifest: {
        allowed_tools: [],
        execution: {
          allowed_commands: [{ id: "library.read", version: "1.0.0" }],
          completion_artifact_kinds: ["configuration-receipt"],
          max_retries: 1,
          max_turns: 4,
          worker_role: "video-worker",
        },
        id: "video.storyboard",
        input_schema: { type: "object" },
        instructions: "生成清晰的视频分镜。",
        output_schema: { type: "object" },
        schema_version: 1,
        version: "1.0.0",
      },
    },
    id: "skill.video-storyboard",
    kind: "skill",
    origin: "human-created",
    revision: 0,
    schema_version: 1,
    scope: { kind: "global" },
    status,
    updated_at: "2026-09-02T00:00:00.000Z",
    validation_issues: [],
  });
}

class Documents implements DocumentStore {
  readonly values = new Map<string, RetrievalDocumentV1>();
  getCalls: string[] = [];
  async clearScope() { return 0; }
  async delete() { return false; }
  async get(id: string) {
    this.getCalls.push(id);
    return this.values.get(id);
  }
  async list(): Promise<readonly RetrievalDocumentV1[]> {
    throw new Error("selected documents must not depend on a bounded list page");
  }
  async put(document: RetrievalDocumentV1) { this.values.set(document.id, document); }
}

describe("task session conversation context", () => {
  it("injects only explicitly selected active Skills", async () => {
    const documents = new Documents();
    const record = skillRecord();

    await expect(loadTaskSessionConversationContext({
      documents,
      records: [record],
      taskSession: session(),
    })).resolves.toMatchObject({ skills: [] });
    await expect(loadTaskSessionConversationContext({
      documents,
      records: [record],
      taskSession: session({
        agent_composition: {
          context_documents: [],
          model_overrides: { planning: null, schema_version: 2 },
          selected_skills: [{ id: "video.storyboard", version: "1.0.0" }],
        },
      }),
    })).resolves.toMatchObject({
      skills: [{ id: "video.storyboard", summary: "生成清晰的视频分镜。", version: "1.0.0" }],
    });
  });

  it("fails closed when a selected Skill is missing or inactive", async () => {
    const taskSession = session({
      agent_composition: {
        context_documents: [],
        model_overrides: { planning: null, schema_version: 2 },
        selected_skills: [{ id: "video.storyboard", version: "1.0.0" }],
      },
    });
    for (const records of [[], [skillRecord("disabled")]]) {
      await expect(loadTaskSessionConversationContext({
        documents: new Documents(),
        records,
        taskSession,
      })).rejects.toMatchObject({ code: "CONFIG_MISSING", retryable: false });
    }
  });

  it("resolves selected documents directly and fails closed when one disappears", async () => {
    const documents = new Documents();
    documents.values.set("brand-guide.chunk-0001", {
      content: "品牌画面保持清新明亮。",
      content_sha256: "d".repeat(64),
      display_label: "品牌说明.md",
      document_id: "brand-guide",
      id: "brand-guide.chunk-0001",
      schema_version: 1,
      scope: "user:global",
      source_sha256: "e".repeat(64),
    });
    const taskSession = session({
      agent_composition: {
        context_documents: [{ display_label: "品牌说明.md", document_id: "brand-guide" }],
        model_overrides: { planning: null, schema_version: 2 },
        selected_skills: [],
      },
    });

    await expect(loadTaskSessionConversationContext({
      documents,
      records: [],
      taskSession,
    })).resolves.toMatchObject({
      context: [expect.objectContaining({ content: "品牌画面保持清新明亮。" })],
    });
    expect(documents.getCalls).toEqual([
      "brand-guide.chunk-0001",
      "brand-guide.chunk-0002",
    ]);

    documents.values.clear();
    await expect(loadTaskSessionConversationContext({
      documents,
      records: [],
      taskSession,
    })).rejects.toMatchObject({ code: "CONFIG_MISSING", retryable: false });
  });
});
