import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  AgentSedimentationService,
  InMemoryAgentLearningEvidenceStore,
  agentLearningContextSchema,
  agentRunSchema,
  type AgentLearningContextV1,
  type AgentRunV1,
} from "@onepix/agent-execution";
import {
  LibraryManagementService,
  type LibraryAuditEventV1,
  type LibraryRecordRepository,
  type ManagedLibraryRecordV1,
} from "@onepix/library-management";
import { DynamicSkillCatalog, SkillRegistry, skillManifestSchema } from "@onepix/skills";
import { createMediaToolDefinitions, ToolRegistry } from "@onepix/tools";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  UtilitySkillCatalogService,
} from "../../src/utility/libraries/service.js";
import {
  DesktopAgentSedimentationLibrary,
} from "../../src/utility/agent/sedimentation.js";

const NOW = "2026-08-20T00:00:00.000Z";
const TEMPLATE = {
  digest: "a".repeat(64),
  id: "onepix.16x9.editorial",
  version: "1.0.0" as const,
};
const PACKAGED_MEDIA_SKILL = skillManifestSchema.parse(JSON.parse(readFileSync(
  join(process.cwd(), "resources/skills/script-to-video.v1.json"),
  "utf8",
)));
const PACKAGED_MEDIA_EXECUTION = (() => {
  const execution = PACKAGED_MEDIA_SKILL.execution;
  if (execution === undefined) throw new Error("Packaged media Skill must be executable");
  return execution;
})();

class Records implements LibraryRecordRepository {
  readonly values = new Map<string, ManagedLibraryRecordV1>();

  async commit(record: ManagedLibraryRecordV1, expectedRevision: number | null): Promise<boolean> {
    const current = this.values.get(record.id);
    if (expectedRevision === null ? current !== undefined || record.revision !== 0 :
      current?.revision !== expectedRevision || record.revision !== expectedRevision + 1) return false;
    this.values.set(record.id, structuredClone(record));
    return true;
  }

  async delete(recordId: string, expectedRevision: number): Promise<boolean> {
    if (this.values.get(recordId)?.revision !== expectedRevision) return false;
    return this.values.delete(recordId);
  }

  async get(recordId: string): Promise<ManagedLibraryRecordV1 | undefined> {
    const value = this.values.get(recordId);
    return value === undefined ? undefined : structuredClone(value);
  }

  async list(): Promise<readonly ManagedLibraryRecordV1[]> {
    return [...this.values.values()].map((value) => structuredClone(value));
  }
}

function createRealLibrary(options: { readonly media?: boolean } = {}) {
  const records = new Records();
  const configurationTool = {
    approval: "conditional",
    async execute(input: { readonly record_id: string }) { return input; },
    id: "library.draft-upsert",
    idempotency: "keyed",
    inputSchema: z.object({ record_id: z.string() }).strict(),
    outputSchema: z.object({ record_id: z.string() }).strict(),
    sideEffect: "local-write",
    version: "1.0.0",
  } as const;
  const tools = new ToolRegistry(options.media === true
    ? createMediaToolDefinitions()
    : [configurationTool]);
  const registeredCommands = options.media === true
    ? PACKAGED_MEDIA_EXECUTION.allowed_commands
    : [{ id: "library.draft-upsert", version: "1.0.0" as const }];
  const catalog = new DynamicSkillCatalog(new SkillRegistry(
    tools,
    options.media === true ? [PACKAGED_MEDIA_SKILL] : [],
    registeredCommands,
  ));
  const skills = new UtilitySkillCatalogService({
    catalog,
    commands: registeredCommands,
    packaged: [],
    pipelines: [{ id: "standard", version: "1.0.0" }],
    records,
    tools,
  });
  const audits: LibraryAuditEventV1[] = [];
  let auditId = 0;
  const library = new LibraryManagementService({
    approvalLifetimeMs: 60_000,
    approvals: {
      async create() { throw new Error("approval is forbidden for sedimentation"); },
      async delete() { return false; },
      async get() { return undefined; },
      async list() { return []; },
    },
    audit: {
      async append(event) { audits.push(event); },
      async list(recordId, limit) { return audits.filter((event) => event.record_id === recordId).slice(0, limit); },
    },
    clock: { now: () => NOW },
    digest: {
      async digest(value) { return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex"); },
    },
    ids: {
      nextApprovalId: () => "unused-approval",
      nextAuditEventId: () => `sedimentation-audit-${auditId += 1}`,
    },
    materialization: {
      async apply() {},
      async remove() {},
    },
    packaged: {
      get() { return undefined; },
      list() { return []; },
    },
    records,
    skills,
  });
  return { catalog, library };
}

function mediaContext() {
  return agentLearningContextSchema.parse({
    admitted_commands: PACKAGED_MEDIA_EXECUTION.allowed_commands,
    configuration_facts: [],
    library_scope: { kind: "global" },
    pipeline: PACKAGED_MEDIA_SKILL.pipeline,
    render_styles: [],
    schema_version: 1,
    skills: [{ id: PACKAGED_MEDIA_SKILL.id, version: PACKAGED_MEDIA_SKILL.version }],
    template_bundles: [TEMPLATE],
  });
}

function configurationContext() {
  return agentLearningContextSchema.parse({
    admitted_commands: [{ id: "library.draft-upsert", version: "1.0.0" }],
    configuration_facts: [{
      command: "library.draft-upsert",
      expected_revision: null,
      record_id: "memory.configuration",
      record_kind: "memory",
      scope: { kind: "global" },
    }],
    library_scope: { kind: "global" },
    render_styles: [],
    schema_version: 1,
    skills: [{ id: "configuration-management", version: "1.0.0" }],
    template_bundles: [],
  });
}

function completedRun(digit: string, context: AgentLearningContextV1): AgentRunV1 {
  const runId = `run_${digit.repeat(32)}`;
  const taskId = `agtask_${digit.repeat(32)}`;
  const budget = {
    max_approval_points: 0,
    max_cost_microunits: 0,
    max_time_ms: 60_000,
    max_tool_calls: 1,
  };
  const artifactKind = context.pipeline === undefined ? "configuration-receipt" : "pipeline-task";
  const specification = {
    allocated_write_paths: [],
    allowed_commands: context.admitted_commands,
    depends_on: [],
    goal: "Execute the admitted structural workflow.",
    id: taskId,
    max_retries: 0,
    max_turns: 2,
    required_artifact_kinds: [artifactKind],
    skill: context.skills[0]!,
    worker_role: "pipeline-worker",
  };
  return agentRunSchema.parse({
    artifacts: [{
      artifact_id: `artifact_pipeline-${digit.repeat(8)}`,
      digest: "b".repeat(64),
      kind: artifactKind,
      label: `task_${"c".repeat(26)}`,
    }],
    created_at: NOW,
    request: {
      approval: {
        approval_id: "sedimentation-integration",
        approved_commands: context.admitted_commands,
        budget,
        bundle_digest: "d".repeat(64),
      },
      autonomy: {
        allow_safe_local_reads: false,
        allow_safe_local_writes: false,
        max_parallel_workers: 1,
      },
      budget,
      goal: "Never publish this prompt.",
      learning_context: context,
      required_artifact_kinds: [artifactKind],
      run_id: runId,
      schema_version: 1,
      tasks: [specification],
    },
    revision: 1,
    schema_version: 1,
    status: "completed",
    summary: "Never publish this observation-shaped summary.",
    tasks: [{
      artifacts: [],
      attempts: 1,
      observations: [],
      specification,
      status: "completed",
    }],
    updated_at: NOW,
  });
}

describe("Desktop Agent sedimentation library", () => {
  it("publishes through the real Library service and leaves a valid declarative Skill draft inactive", async () => {
    const { catalog, library } = createRealLibrary({ media: true });
    const settlement = new AgentSedimentationService({
      evidence: new InMemoryAgentLearningEvidenceStore(),
      library: new DesktopAgentSedimentationLibrary({
        clock: { now: () => NOW },
        library,
      }),
    });
    const signal = new AbortController().signal;
    await settlement.recordCompletedRun(completedRun("1", mediaContext()), signal);
    await settlement.recordCompletedRun(completedRun("2", mediaContext()), signal);

    const records = await library.list();
    expect(records.map((record) => [record.kind, record.status])).toEqual([
      ["knowledge-collection", "disabled"],
      ["memory", "active"],
      ["skill", "draft"],
    ]);
    const skill = records.find((record) => record.kind === "skill");
    expect(skill).toMatchObject({
      definition: {
        kind: "manifest-v1",
        manifest: {
          allowed_tools: [],
          execution: {
            allowed_commands: [
              { id: "pipeline.execute", version: "1.0.0" },
              { id: "workspace.list", version: "1.0.0" },
              { id: "workspace.read-text", version: "1.0.0" },
              { id: "workspace.write-text", version: "1.0.0" },
            ],
            completion_artifact_kinds: ["pipeline-task"],
          },
          pipeline: { id: "standard", version: "1.0.0" },
        },
      },
      status: "draft",
      validation_issues: [],
    });
    expect(skill?.kind === "skill" && skill.definition.kind === "manifest-v1" && catalog.resolve({
      id: skill.definition.manifest.id,
      version: skill.definition.manifest.version,
    })).toBeUndefined();
    const suffixes = records.map((record) => record.id.slice(-64));
    expect(new Set(suffixes).size).toBe(1);
    expect(records.map((record) => record.id)).toEqual([
      `sediment-knowledge-${suffixes[0]}`,
      `sediment-memory-${suffixes[0]}`,
      `sediment-skill-${suffixes[0]}`,
    ]);
    expect(suffixes[0]).toMatch(/^[a-f0-9]{64}$/u);
    expect(JSON.stringify(records)).not.toContain("Never publish");
  });

  it("keeps configuration commands as validated Tools while the learned Skill remains a draft", async () => {
    const { catalog, library } = createRealLibrary();
    const settlement = new AgentSedimentationService({
      evidence: new InMemoryAgentLearningEvidenceStore(),
      library: new DesktopAgentSedimentationLibrary({
        clock: { now: () => NOW },
        library,
      }),
    });
    const signal = new AbortController().signal;
    await settlement.recordCompletedRun(completedRun("3", configurationContext()), signal);
    await settlement.recordCompletedRun(completedRun("4", configurationContext()), signal);

    const records = await library.list();
    expect(records.map((record) => [record.kind, record.status])).toEqual([
      ["knowledge-collection", "disabled"],
      ["skill", "draft"],
    ]);
    const skill = records.find((record) => record.kind === "skill");
    expect(skill).toMatchObject({
      definition: {
        kind: "manifest-v1",
        manifest: {
          allowed_tools: [{ id: "library.draft-upsert", version: "1.0.0" }],
          execution: {
            allowed_commands: [{ id: "library.draft-upsert", version: "1.0.0" }],
            completion_artifact_kinds: ["configuration-receipt"],
          },
        },
      },
      status: "draft",
      validation_issues: [],
    });
    expect(skill?.kind === "skill" && skill.definition.kind === "manifest-v1" && catalog.resolve({
      id: skill.definition.manifest.id,
      version: skill.definition.manifest.version,
    })).toBeUndefined();
  });
});
