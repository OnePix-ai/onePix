import { describe, expect, it } from "vitest";

import {
  AgentSedimentationService,
  InMemoryAgentLearningEvidenceStore,
  agentLearningContextSchema,
  agentRunSchema,
  captureAgentLearningEvidenceStore,
  parseAgentRunRequest,
  type AgentLearningPublicationV1,
  type AgentRunV1,
} from "../src/index.js";

const TEMPLATE = {
  digest: "a".repeat(64),
  id: "onepix.16x9.editorial",
  version: "1.0.0" as const,
};
const PROJECT_ID = `project_${"p".repeat(26)}`;

function learningContext(scope: "global" | typeof PROJECT_ID = "global") {
  return agentLearningContextSchema.parse({
    admitted_commands: [{ id: "pipeline.execute", version: "1.0.0" }],
    library_scope: scope === "global"
      ? { kind: "global" }
      : { kind: "project", project_id: scope },
    pipeline: { id: "standard", version: "1.0.0" },
    render_styles: [{ kind: "compiled-bundle", bundle: TEMPLATE }],
    schema_version: 1,
    skills: [{ id: "script-to-video", version: "1.0.0" }],
    task_templates: [],
    template_bundles: [TEMPLATE],
  });
}

function completedRun(runId: string, scope: "global" | typeof PROJECT_ID = "global"): AgentRunV1 {
  const taskId = `agtask_${runId.slice(-32)}`;
  const budget = {
    max_approval_points: 0,
    max_cost_microunits: 0,
    max_time_ms: 60_000,
    max_tool_calls: 1,
  };
  const specification = {
    allocated_write_paths: [],
    allowed_commands: [{ id: "pipeline.execute", version: "1.0.0" as const }],
    depends_on: [],
    goal: "Execute the approved workflow.",
    id: taskId,
    max_retries: 0,
    max_turns: 2,
    required_artifact_kinds: ["pipeline-task"],
    skill: { id: "script-to-video", version: "1.0.0" as const },
    worker_role: "pipeline-worker",
  };
  return {
    artifacts: [{
      artifact_id: `artifact_pipeline-${runId.slice(-8)}`,
      digest: "b".repeat(64),
      kind: "pipeline-task",
      label: `task_${"c".repeat(26)}`,
    }],
    created_at: "2026-08-20T00:00:00.000Z",
    request: {
      approval: {
        approval_id: "settlement-test",
        approved_commands: [],
        budget,
        bundle_digest: "d".repeat(64),
      },
      autonomy: {
        allow_safe_local_reads: false,
        allow_safe_local_writes: false,
        max_parallel_workers: 1,
      },
      budget,
      goal: "This raw goal must never become evidence.",
      learning_context: learningContext(scope),
      required_artifact_kinds: ["pipeline-task"],
      run_id: runId,
      schema_version: 1,
      tasks: [specification],
    },
    revision: 4,
    schema_version: 1,
    status: "completed",
    summary: "Completed with a provider response that must not be retained.",
    tasks: [{
      artifacts: [{
        artifact_id: `artifact_pipeline-${runId.slice(-8)}`,
        digest: "b".repeat(64),
        kind: "pipeline-task",
        label: `task_${"c".repeat(26)}`,
      }],
      attempts: 1,
      observations: [],
      specification,
      status: "completed",
      summary: "Transcript-shaped worker text must not be retained.",
    }],
    updated_at: "2026-08-20T00:00:01.000Z",
  };
}

class RecordingLibrary {
  readonly records = new Map<string, AgentLearningPublicationV1>();
  readonly operations: string[] = [];
  readonly #onPublish: () => void;

  constructor(onPublish: () => void = () => undefined) {
    this.#onPublish = onPublish;
  }

  readonly get = async (recordId: string) => this.records.get(recordId);

  readonly publish = async (publication: AgentLearningPublicationV1) => {
    this.#onPublish();
    this.operations.push(`publish:${publication.kind}`);
    if (this.records.has(publication.record_id)) return { status: "conflict" as const };
    this.records.set(publication.record_id, publication);
    return { publication, status: "applied" as const };
  };

  get port() {
    return Object.freeze({ get: this.get, publish: this.publish });
  }
}

describe("Agent evidence-driven sedimentation", () => {
  it("accepts only a cloned, duplicate-free structural learning context", () => {
    const context = learningContext();
    expect(Object.isFrozen(context)).toBe(true);
    expect(Object.isFrozen(context.template_bundles)).toBe(true);
    expect(() => agentLearningContextSchema.parse({ ...context, prompt: "retain me" })).toThrow();
    expect(() => agentLearningContextSchema.parse({
      ...context,
      admitted_commands: [...context.admitted_commands, ...context.admitted_commands],
    })).toThrow();
    const run = completedRun(`run_${"0".repeat(32)}`);
    expect(() => parseAgentRunRequest({
      ...run.request,
      learning_context: {
        ...run.request.learning_context,
        skills: [{ id: "untrusted-skill", version: "1.0.0" }],
      },
    })).toThrow("learning context");
    expect(() => agentLearningContextSchema.parse({
      ...context,
      library_scope: { kind: "project", project_id: `project_${"a".repeat(26)}` },
      task_templates: [{
        project_id: `project_${"b".repeat(26)}`,
        revision: 1,
        task_template_id: `task_template_${"t".repeat(26)}`,
      }],
    })).toThrow(/scope/iu);
  });

  it("records distinct completed runs before publishing at threshold two and deduplicates replay", async () => {
    const backing = new InMemoryAgentLearningEvidenceStore();
    const order: string[] = [];
    const evidence = Object.freeze({
      get: backing.get,
      markSettled: backing.markSettled,
      async record(item: Parameters<typeof backing.record>[0]) {
        order.push("evidence.record");
        return backing.record(item);
      },
    });
    const library = new RecordingLibrary(() => order.push("library.publish"));
    const service = new AgentSedimentationService({ evidence, library: library.port });
    const signal = new AbortController().signal;

    expect(() => agentRunSchema.parse(completedRun(`run_${"1".repeat(32)}`))).not.toThrow();
    await service.recordCompletedRun(completedRun(`run_${"1".repeat(32)}`), signal);
    await service.recordCompletedRun(completedRun(`run_${"1".repeat(32)}`), signal);
    expect(library.operations).toEqual([]);

    await service.recordCompletedRun(completedRun(`run_${"2".repeat(32)}`), signal);
    expect(library.operations).toEqual([
      "publish:memory",
      "publish:knowledge",
      "publish:skill",
    ]);
    const state = await backing.get([...library.records.values()][0]!.fact_digest);
    expect(state?.source_run_ids).toEqual([
      `run_${"1".repeat(32)}`,
      `run_${"2".repeat(32)}`,
    ]);
    expect(state?.settled).toBe(true);
    expect(order.lastIndexOf("evidence.record")).toBeLessThan(order.indexOf("library.publish"));

    await service.recordCompletedRun(completedRun(`run_${"e".repeat(32)}`), signal);
    expect(library.operations).toHaveLength(3);
    await expect(backing.get([...library.records.values()][0]!.fact_digest)).resolves.toMatchObject({
      source_run_ids: [`run_${"1".repeat(32)}`, `run_${"2".repeat(32)}`],
    });
  });

  it("publishes only active Memory, disabled Knowledge, and draft declarative Skill records", async () => {
    const evidence = new InMemoryAgentLearningEvidenceStore();
    const library = new RecordingLibrary();
    const service = new AgentSedimentationService({ evidence, library: library.port });
    const signal = new AbortController().signal;
    await service.recordCompletedRun(completedRun(`run_${"3".repeat(32)}`), signal);
    await service.recordCompletedRun(completedRun(`run_${"4".repeat(32)}`), signal);

    const publications = [...library.records.values()];
    expect(publications.map((entry) => [entry.kind, entry.status])).toEqual([
      ["memory", "active"],
      ["knowledge", "disabled"],
      ["skill", "draft"],
    ]);
    const skill = publications.find((entry) => entry.kind === "skill");
    expect(skill?.manifest.execution?.allowed_commands).toEqual([
      { id: "pipeline.execute", version: "1.0.0" },
    ]);
    expect(skill?.manifest.allowed_tools).toEqual([]);
    expect(skill?.manifest.execution?.completion_artifact_kinds).toEqual(["pipeline-task"]);
    expect(skill?.manifest).not.toHaveProperty("code");
    expect(skill?.manifest).not.toHaveProperty("script");
    expect(skill?.manifest).not.toHaveProperty("entrypoint");
    expect(JSON.stringify(publications)).not.toContain("raw goal");
    expect(JSON.stringify(publications)).not.toContain("provider response");
    expect(JSON.stringify(publications)).not.toContain("Transcript-shaped");
  });

  it("separates project/global facts and rejects non-completed runs without effects", async () => {
    const evidence = new InMemoryAgentLearningEvidenceStore();
    const library = new RecordingLibrary();
    const service = new AgentSedimentationService({ evidence, library: library.port });
    const signal = new AbortController().signal;
    await service.recordCompletedRun(completedRun(`run_${"5".repeat(32)}`), signal);
    await service.recordCompletedRun(completedRun(`run_${"6".repeat(32)}`, PROJECT_ID), signal);
    const failed = { ...completedRun(`run_${"7".repeat(32)}`), status: "failed" as const };
    await service.recordCompletedRun(failed, signal);
    expect(library.operations).toEqual([]);
  });

  it("produces zero evidence for malformed and every non-completed run state", async () => {
    const backing = new InMemoryAgentLearningEvidenceStore();
    let evidenceRecords = 0;
    const evidence = Object.freeze({
      get: backing.get,
      markSettled: backing.markSettled,
      async record(item: Parameters<typeof backing.record>[0]) {
        evidenceRecords += 1;
        return backing.record(item);
      },
    });
    const library = new RecordingLibrary();
    const service = new AgentSedimentationService({ evidence, library: library.port });
    const signal = new AbortController().signal;
    for (const [status, digit] of [
      ["failed", "5"],
      ["cancelled", "6"],
      ["running", "7"],
      ["awaiting_approval", "8"],
    ] as const) {
      await service.recordCompletedRun({
        ...completedRun(`run_${digit.repeat(32)}`),
        status,
      }, signal);
    }
    const incomplete = completedRun(`run_${"f".repeat(32)}`);
    await expect(service.recordCompletedRun({
      ...incomplete,
      tasks: [{ ...incomplete.tasks[0]!, status: "running" }],
    }, signal)).rejects.toThrow("Agent settlement failed");
    await expect(service.recordCompletedRun({
      ...completedRun(`run_${"0".repeat(32)}`),
      unexpected: "authority",
    } as AgentRunV1, signal)).rejects.toThrow("Agent settlement failed");

    expect(evidenceRecords).toBe(0);
    expect(library.operations).toEqual([]);
  });

  it("recovers a phase-two success when settlement marking previously failed by exact read-back", async () => {
    const memory = new InMemoryAgentLearningEvidenceStore();
    let failures = 1;
    const evidence = Object.freeze({
      get: memory.get,
      async markSettled(factDigest: string, publicationIds: readonly string[]) {
        if (failures-- > 0) throw new Error("simulated crash after publication");
        return memory.markSettled(factDigest, publicationIds);
      },
      record: memory.record,
    });
    const library = new RecordingLibrary();
    const service = new AgentSedimentationService({ evidence, library: library.port });
    const signal = new AbortController().signal;
    await service.recordCompletedRun(completedRun(`run_${"8".repeat(32)}`), signal);
    await expect(service.recordCompletedRun(completedRun(`run_${"9".repeat(32)}`), signal)).rejects.toThrow(
      "Agent settlement failed",
    );
    expect(library.operations).toHaveLength(3);

    await service.recordCompletedRun(completedRun(`run_${"9".repeat(32)}`), signal);
    expect(library.operations).toHaveLength(3);
  });

  it("does not begin a publication after the independent settlement signal aborts during read-back", async () => {
    const evidence = new InMemoryAgentLearningEvidenceStore();
    const controller = new AbortController();
    let publishes = 0;
    const service = new AgentSedimentationService({
      evidence,
      library: Object.freeze({
        async get() {
          controller.abort();
          return undefined;
        },
        async publish(publication: AgentLearningPublicationV1) {
          publishes += 1;
          return { publication, status: "applied" as const };
        },
      }),
    });
    await service.recordCompletedRun(completedRun(`run_${"a".repeat(32)}`), controller.signal);

    await expect(service.recordCompletedRun(
      completedRun(`run_${"b".repeat(32)}`),
      controller.signal,
    )).rejects.toThrow("Agent settlement failed");

    expect(publishes).toBe(0);
  });

  it("rejects a non-exact deterministic ID collision and leaves durable evidence unsettled", async () => {
    const evidence = new InMemoryAgentLearningEvidenceStore();
    let collidedDigest = "";
    let publishes = 0;
    const service = new AgentSedimentationService({
      evidence,
      library: Object.freeze({
        async get(recordId: string): Promise<AgentLearningPublicationV1 | undefined> {
          if (!recordId.startsWith("sediment-memory-")) return undefined;
          collidedDigest = recordId.slice(-64);
          return {
            content: "Foreign content at a deterministic record ID.",
            fact_digest: collidedDigest,
            kind: "memory",
            name: "Foreign record",
            record_id: recordId,
            schema_version: 1,
            scope: { kind: "global" },
            status: "active",
          };
        },
        async publish(publication: AgentLearningPublicationV1) {
          publishes += 1;
          return { publication, status: "applied" as const };
        },
      }),
    });
    const signal = new AbortController().signal;
    await service.recordCompletedRun(completedRun(`run_${"c".repeat(32)}`), signal);

    await expect(service.recordCompletedRun(
      completedRun(`run_${"d".repeat(32)}`),
      signal,
    )).rejects.toThrow("Agent settlement failed");

    expect(publishes).toBe(0);
    await expect(evidence.get(collidedDigest)).resolves.toMatchObject({
      settled: false,
      source_run_ids: [`run_${"c".repeat(32)}`, `run_${"d".repeat(32)}`],
    });
  });

  it("captures closed ports without inherited, accessor, extra, or receiver authority", async () => {
    const backing = new InMemoryAgentLearningEvidenceStore();
    class InheritedEvidencePort {
      get = backing.get;
      markSettled = backing.markSettled;
      record = backing.record;
    }
    expect(() => captureAgentLearningEvidenceStore(new InheritedEvidencePort())).not.toThrow();
    class PrototypeEvidencePort {
      get() { return backing.get("0".repeat(64)); }
      markSettled() { return Promise.resolve(); }
      record(item: Parameters<typeof backing.record>[0]) { return backing.record(item); }
    }
    expect(() => captureAgentLearningEvidenceStore(new PrototypeEvidencePort())).toThrow("Agent settlement failed");
    const accessor = Object.defineProperties({}, {
      get: { enumerable: true, get: () => backing.get },
      markSettled: { enumerable: true, value: backing.markSettled },
      record: { enumerable: true, value: backing.record },
    });
    expect(() => captureAgentLearningEvidenceStore(accessor as never)).toThrow("Agent settlement failed");
    expect(() => captureAgentLearningEvidenceStore({
      get: backing.get,
      markSettled: backing.markSettled,
      record: backing.record,
      writeArbitraryFile() {},
    } as never)).toThrow("Agent settlement failed");

    const receiverAware = Object.create({ authority: "forbidden" }) as {
      get: typeof backing.get;
      markSettled: typeof backing.markSettled;
      record: typeof backing.record;
    };
    Object.defineProperties(receiverAware, {
      get: { enumerable: true, value: function (digest: string) {
        if ((this as { authority?: string } | undefined)?.authority !== undefined) throw new Error("receiver leaked");
        return backing.get(digest);
      } },
      markSettled: { enumerable: true, value: function (digest: string, ids: readonly string[]) {
        if ((this as { authority?: string } | undefined)?.authority !== undefined) throw new Error("receiver leaked");
        return backing.markSettled(digest, ids);
      } },
      record: { enumerable: true, value: function (item: Parameters<typeof backing.record>[0]) {
        if ((this as { authority?: string } | undefined)?.authority !== undefined) throw new Error("receiver leaked");
        return backing.record(item);
      } },
    });
    const service = new AgentSedimentationService({
      evidence: receiverAware,
      library: new RecordingLibrary().port,
    });
    await expect(service.recordCompletedRun(
      completedRun(`run_${"a".repeat(32)}`),
      new AbortController().signal,
    )).resolves.toBeUndefined();

    const libraryAccessor = Object.defineProperties({}, {
      get: { enumerable: true, get: () => async () => undefined },
      publish: { enumerable: true, value: async () => ({ status: "conflict" }) },
    });
    expect(() => new AgentSedimentationService({
      evidence: backing,
      library: libraryAccessor as never,
    })).toThrow("Agent settlement failed");
    expect(() => new AgentSedimentationService({
      evidence: backing,
      library: { ...new RecordingLibrary().port, activate() {} } as never,
    })).toThrow("Agent settlement failed");
  });
});
