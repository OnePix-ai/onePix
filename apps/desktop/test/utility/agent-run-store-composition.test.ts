import { createHash } from "node:crypto";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { configurationCatalogDigest, createAgentConfigurationPlan } from "@onepix/agent-contracts";
import {
  AgentCapabilityRunner,
  AgentCommandRegistry,
  AgentSedimentationService,
  ManagedAgentExecutionStartPort,
  type AgentCommandDefinition,
} from "@onepix/agent-execution";
import { createStandardInput } from "@onepix/application";
import { templateBundleRefSchema } from "@onepix/domain";
import { LibraryManagementService } from "@onepix/library-management";
import {
  FileLibraryApprovalStore,
  FileLibraryAuditStore,
  FileLibraryRecordRepository,
} from "@onepix/persistence";
import { z } from "zod";
import { libraryDraftUpsertToolInputSchema } from "@onepix/tools";
import { describe, expect, test } from "vitest";

import { FileAgentRunStore } from "../../src/utility/agent/run-store.js";
import { FileAgentLearningEvidenceStore } from "../../src/utility/agent/sedimentation-store.js";
import { DesktopAgentSedimentationLibrary } from "../../src/utility/agent/sedimentation.js";

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

describe("Desktop AgentRun composition", () => {
  test("persists real managed media and configuration executions through one FileAgentRunStore", async () => {
    const root = await mkdtemp(join(await realpath(tmpdir()), "onepix-agent-run-composition-"));
    try {
      const store = new FileAgentRunStore(root);
      let auditId = 0;
      const library = new LibraryManagementService({
        approvalLifetimeMs: 60_000,
        approvals: new FileLibraryApprovalStore(root),
        audit: new FileLibraryAuditStore(root),
        clock: { now: () => "2026-08-20T00:00:00.000Z" },
        digest: { async digest(value) { return createHash("sha256").update(JSON.stringify(value)).digest("hex"); } },
        ids: {
          nextApprovalId: () => "unused-approval",
          nextAuditEventId: () => `composition-audit-${auditId += 1}`,
        },
        materialization: { async apply() {}, async remove() {} },
        packaged: { get: () => undefined, list: () => [] },
        records: new FileLibraryRecordRepository(root),
        skills: { async activate() {}, async validate() { return []; } },
      });
      const settlement = new AgentSedimentationService({
        evidence: new FileAgentLearningEvidenceStore(root),
        library: new DesktopAgentSedimentationLibrary({
          clock: { now: () => "2026-08-20T00:00:00.000Z" },
          library,
        }),
      });
      const key = "7".repeat(64);
      const budget = {
        max_approval_points: 1,
        max_cost_microunits: 100_000,
        max_time_ms: 60_000,
        max_tool_calls: 1,
      };
      const template = templateBundleRefSchema.parse({
        digest: "8".repeat(64),
        id: "onepix.1080x1920.agent-run-composition",
        version: "1.0.0",
      });
      const selection = {
        model_id: "fixture",
        profile_id: "provider_profile_00000000000000000000000000",
        provider_id: "deterministic",
      } as const;
      const managed = new ManagedAgentExecutionStartPort({
        delegate: {
          async retryPending() {},
          async start() { return { pipeline_task_id: "task_agent_run_composition" }; },
        },
        settlement,
        skills: {
          resolve() {
            return {
              allowed_commands: [{ id: "pipeline.execute", version: "1.0.0" }],
              completion_artifact_kinds: ["pipeline-task"],
              max_retries: 0,
              max_turns: 2,
              worker_role: "script-to-video-worker",
            } as const;
          },
        },
        store,
      });
      await managed.start({
        input: createStandardInput({
          mode: "fixed",
          schema_version: 2,
          speech: { mode: "direct", selection },
          text: "Create a durable managed media run.",
          text_selection: selection,
          visual: selection,
        }, { defaultTemplate: template }),
        kind: "standard",
      }, {
        approval: { approval_id: "approval-managed-composition", budget, bundle_digest: key },
        idempotency_key: key,
      });

      const calls: string[] = [];
      const command: AgentCommandDefinition<z.infer<typeof libraryDraftUpsertToolInputSchema>, {
        readonly record_id: string;
        readonly revision: number;
        readonly status: "applied";
      }> = {
        approval: "conditional",
        description: "Create a durable configuration receipt.",
        async execute(input) {
          calls.push(input.record_id);
          return { record_id: input.record_id, revision: 1, status: "applied" };
        },
        id: "library.draft-upsert",
        idempotency: "keyed",
        inputSchema: libraryDraftUpsertToolInputSchema,
        outputSchema: z.object({
          record_id: z.string(),
          revision: z.number().int(),
          status: z.literal("applied"),
        }).strict(),
        sideEffect: "local-write",
        version: "1.0.0",
      };
      const configurationBudget = { ...budget, max_cost_microunits: 0 };
      const configurationCatalogValue = {
        library_records: [],
        query: { library_scope: "global" as const },
        render_style_builtins: [],
        render_styles: [],
        schema_version: 1 as const,
        task_templates: [],
      };
      const configurationCatalog = {
        ...configurationCatalogValue,
        catalog_digest: await configurationCatalogDigest(configurationCatalogValue),
      };
      const plan = await createAgentConfigurationPlan({
        budget: configurationBudget,
        catalog_digest: configurationCatalog.catalog_digest,
        goal: "Persist one approved configuration run.",
        schema_version: 1,
        steps: [{
          command: { id: command.id, version: command.version },
          depends_on: [],
          input: {
            record: {
              content: "Persist one approved configuration run.",
              kind: "memory",
              name: "Durable composition",
              scope: "global",
            },
            record_id: "memory.durable-composition",
          },
          step_id: `cfgstep_${"a".repeat(32)}`,
        }],
      });
      const configuration = new AgentCapabilityRunner({
        catalog: {
          async currentSnapshot() { return configurationCatalog; },
        },
        clock: { now: () => "2026-08-20T00:00:00.000Z" },
        commands: new AgentCommandRegistry([command]),
        settlement,
        skill: {
          allowed_commands: [{ id: command.id, version: command.version }],
          completion_artifact_kinds: ["configuration-receipt"],
          max_retries: 0,
          max_turns: 2,
          worker_role: "configuration-management-worker",
        },
        store,
      });
      const configurationResult = await configuration.executeApproved(plan, {
        approval_id: "approval-configuration-composition",
        approved_commands: [{ id: command.id, version: command.version }],
        budget: configurationBudget,
        bundle_digest: plan.digest,
      }, { signal: new AbortController().signal });

      const mediaRunId = `run_${sha256(`run:${key}`).slice(0, 32)}`;
      const configurationRunId = `run_${sha256(`run:${plan.digest}`).slice(0, 32)}`;
      expect((await store.get(mediaRunId))?.status).toBe("completed");
      expect((await store.get(configurationRunId))?.status).toBe("completed");
      expect(configurationResult.status).toBe("completed");
      expect(calls).toEqual(["memory.durable-composition"]);
      expect((await readdir(join(root, "runs"))).sort()).toEqual([
        `${configurationRunId}.v1.json`,
        `${mediaRunId}.v1.json`,
      ].sort());
      expect(await readdir(join(root, "learning-evidence"))).toHaveLength(2);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});
