import { videoCreationDocumentSchema } from "@onepix/domain";
import { createOnePixUserDataLayoutFromRoot, onePixPathFlavorForPlatform } from "../../../../packages/node-engine/src/internal/shared/onepix-user-data-layout.js";
import { schemaPlanningSelectionFixture } from "../../../../tests/support/configuration-cleanup-planning-fixtures.js";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { agentPlanBundleSchema, agentSessionSchema, agentGoalRequestSchema } from "@onepix/agent-contracts";
import type { AgentSessionV1 } from "@onepix/agent-contracts";
import { createStandardInput, createBatchChildRequest } from "@onepix/application";
import { templateBundleRefSchema, pipelineRequestSchema } from "@onepix/domain";
import { FileTaskSessionStore, FileAgentSessionStore } from "@onepix/persistence";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import * as planEntry from "../../src/utility/task-session/creation-plan-entry.js";
import * as agentRecords from "../../../../packages/persistence/src/agent-record-file.js";
import { readAgentRecord, recordFileName } from "../../../../packages/persistence/src/agent-record-file.js";
import {createProviderConfigSnapshot} from "@onepix/provider-adapters";
import type {TaskRunV1} from "@onepix/domain";
import type {DesktopCreationEntryDependencies} from "../../src/utility/task-session/creation-entry.js";

// Preserve the original failure in test diagnostics before the resource boundary
// returns its deliberately generic public recovery result. Execution stays real.
vi.mock("@onepix/application", async importOriginal => {
  const original = await importOriginal<typeof import("@onepix/application")>();
  return {
    ...original,
    resourceOwnerResult: <T>(run: () => Promise<T>) => original.resourceOwnerResult(async () => {
      try {
        return await run();
      } catch (error) {
        if (!(error instanceof original.ResourceOwnerError)) {
          try {
            console.error("Original creation resource failure", error instanceof Error
              ? { name: error.name, stack: error.stack?.slice(0, 6_000) }
              : { type: typeof error });
          } catch {
            // Diagnostics must never replace the original execution failure.
          }
        }
        throw error;
      }
    }),
  };
});
const NOW = "2026-09-07T00:00:00Z";
const SESSION_ID = `agt_${"a".repeat(32)}`;
const BUDGET = {
  max_approval_points: 3,
  max_cost_microunits: 5000000,
  max_time_ms: 300000,
  max_tool_calls: 3
};
const FIXTURE_SELECTION = {
  profile_id: `provider_profile_${"a".repeat(26)}`,
  provider_id: "fixture",
  model_id: "fixture"
};
const GOAL = agentGoalRequestSchema.parse({
  schema_version: 1,
  budget: BUDGET,
  capability_requirements: [],
  constraints: {},
  context_scopes: [],
  desired_artifact_kinds: ["video"],
  goal: "Film",
  preferred_pipeline: {
    id: "standard",
    version: "1.0.0"
  },
  prompt_version: "1.0.0",
  skill_set_version: "1.0.0"
});
function reviewedSession(modelId: string): AgentSessionV1 {
  const selection = {
    ...FIXTURE_SELECTION,
    model_id: modelId
  };
  const input = createStandardInput({
    mode: "fixed",
    schema_version: 2,
    speech: {
      mode: "direct",
      selection
    },
    text: "Create one concise scene.",
    text_selection: selection,
    visual: selection
  }, {
    defaultTemplate: templateBundleRefSchema.parse({
      digest: "c".repeat(64),
      id: "onepix.1080x1920.agent",
      version: "1.0.0"
    })
  });
  const plan = {
    approval_points: [],
    budget: BUDGET,
    capability_requirements: [],
    constraints: {},
    estimates: {
      approval_points: 0,
      cost_microunits: 0,
      time_ms: 100,
      tool_calls: 1
    },
    max_steps: 1,
    pipeline: {
      id: "standard",
      version: "1.0.0"
    },
    schema_version: 1,
    steps: [{
      description: "Prepare the deterministic request.",
      id: "prepare-request",
      stage: "generate_content",
      tools: [{
        id: "content.generate",
        version: "1.0.0"
      }],
      version: "1.0.0"
    }],
    target_artifacts: [{
      kind: "video",
      path: `agent/${SESSION_ID}/output.mp4`
    }]
  } as const;
  const bundle = agentPlanBundleSchema.parse({
    agent_session_id: SESSION_ID,
    bundle_digest: "c".repeat(64),
    citations: [],
    context_digest: "d".repeat(64),
    execution_request: {
      input,
      kind: "standard"
    },
    model_digest: "e".repeat(64),
    plan,
    plan_id: `pln_${"f".repeat(32)}`,
    prompt_digest: "1".repeat(64),
    registry_digest: "2".repeat(64),
    schema_version: 1,
    skill: {
      id: "script-to-video",
      version: "1.0.0"
    },
    skill_set_digest: "3".repeat(64),
    status: "awaiting_approval"
  });
  return agentSessionSchema.parse({
    agent_session_id: SESSION_ID,
    bundle,
    created_at: NOW,
    goal_request: GOAL,
    revision: 2,
    schema_version: 1,
    status: "awaiting_approval",
    updated_at: NOW
  });
}
function plannedSession() {
  const reviewed = reviewedSession("fixture");
  return agentSessionSchema.parse({
    ...reviewed,
    bundle: {
      ...reviewed.bundle!,
      bundle_digest: "d".repeat(64)
    },
    revision: 3
  });
}
function batchInput(topics: readonly string[] = ["first", "second"]) {
  return {
    configuration: {
      template: templateBundleRefSchema.parse({id:"onepix.1080x1920.agent",version:"1.0.0",digest:"c".repeat(64)}),
      n_scenes: 3,
      speech: {
        mode: "direct" as const,
        selection: FIXTURE_SELECTION
      },
      text_selection: FIXTURE_SELECTION,
      visual: {
        ...FIXTURE_SELECTION,
        max_prompt_words: 60,
        min_prompt_words: 30
      }
    },
    schema_version: 2 as const,
    topics: [...topics]
  };
}
function batchPlannedSession(bundleDigest: string, topics: readonly string[] = ["first", "second"]) {
  return agentSessionSchema.parse({
    ...plannedSession(),
    bundle: {
      ...plannedSession().bundle!,
      bundle_digest: bundleDigest,
      execution_request: {
        input: batchInput(topics),
        kind: "batch"
      }
    }
  });
}
it("resumes only the frozen original approved pipeline, preserving its snapshot and UNKNOWN lookup",async()=>{
 const root=await mkdtemp(join(tmpdir(),"approved-original-recovery-")),sessions=new FileAgentSessionStore(root),runs=new Map<string,TaskRunV1>();
 const snapshot=createProviderConfigSnapshot({schema_version:6,revision:1,profiles:[],defaults:{},agent_defaults:{}}),pins:unknown[]=[],resume=vi.fn(async()=>{});let starts=0;
 const dependencies:DesktopCreationEntryDependencies={root,clock:{now:()=>new Date(NOW)},metadata:new FileTaskSessionStore(root),workspaces:{load:async task_id=>({schema_version:1,task_id,display_title:"Approved original",output_policy:"global",created_at:NOW,updated_at:NOW})},tasks:{loadRun:async id=>runs.get(id),loadMetadata:async()=>undefined},artifacts:{list:async()=>[],get:async()=>undefined},savedSnapshots:{loadForTask:async()=>snapshot},snapshots:{retainForTasks:async(ids,scope,options)=>{pins.push({ids,scope,options});return {snapshot,activate:async()=>{},release:async()=>{}};}},kernel:{cancel:async()=>{},resume,startWithAcceptance:(task_id,request,options)=>{starts++;runs.set(task_id,{schema_version:1,task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:"running",created_at:NOW,updated_at:NOW,provider_invocation_scope:options!.provider_invocation_scope!,origin:options!.origin!});return {accepted:Promise.resolve(),completion:Promise.resolve()};}}};
 let entry=new DesktopCreationEntry(dependencies);
 const createPlan=()=>new planEntry.DesktopCreationPlanEntry({entry,sessions,revalidate:async session=>session.bundle!,workspace:{bindBeforeStart:async()=>{}},delegate:{start:async(request,options)=>{if(request.kind!=="standard")throw Error("unexpected_kind");const taskId=planEntry.approvedTaskId(options.idempotency_key);await entry.startApprovedKernel(taskId,pipelineRequestSchema.parse({schema_version:1,pipeline_id:request.kind,pipeline_version:"1.0.0",input:request.input}),{provider_invocation_scope:"agent-interactive"}).accepted;return {pipeline_task_id:taskId};}},batch:{lookup:async()=>undefined,cancel:async()=>undefined}});
 try{
  const reviewed=agentSessionSchema.parse({...plannedSession(),revision:0});await sessions.save(reviewed,null);const bundle=reviewed.bundle!;
  await createPlan().approve({schema_version:1,decision:"approved",agent_session_id:reviewed.agent_session_id,approval_id:"approval_original",budget:bundle.plan.budget,bundle_digest:bundle.bundle_digest,context_digest:bundle.context_digest,plan_id:bundle.plan_id});
  const taskId=planEntry.approvedTaskId(bundle.bundle_digest),admission=(await entry.originalAdmission(taskId))!;
  // A legitimate later message changes aggregate/journal revision, not the frozen approval.
  await entry.controller.send({task_session_id:admission.task_session_id,event_id:"approved_maintenance",text:"Keep original source facts."});
  entry=new DesktopCreationEntry(dependencies);createPlan();
  const approved=(await sessions.get(reviewed.agent_session_id))!;
  for(const change of [{approval_id:"foreign"},{bundle:{...approved.bundle!,context_digest:"e".repeat(64)}},{bundle:{...approved.bundle!,bundle_digest:"e".repeat(64)}},{bundle:{...approved.bundle!,plan:{...approved.bundle!.plan,budget:{...approved.bundle!.plan.budget,max_tool_calls:99}}}}]){
   let current=(await sessions.get(reviewed.agent_session_id))!;await sessions.save(agentSessionSchema.parse({...current,...change,revision:current.revision+1}),current.revision);
   await expect(entry.resume(taskId,admission.task_session_id)).rejects.toThrow("creation_approved_recovery_binding_mismatch");expect(resume).not.toHaveBeenCalled();
   current=(await sessions.get(reviewed.agent_session_id))!;await sessions.save({...approved,revision:current.revision+1},current.revision);
  }
  dependencies.savedSnapshots!.loadForTask=async()=>{const current=(await sessions.get(reviewed.agent_session_id))!;await sessions.save({...current,approval_id:"changed_while_pinning",revision:current.revision+1},current.revision);return snapshot;};
  await expect(entry.resume(taskId,admission.task_session_id)).rejects.toThrow("creation_approved_recovery_binding_mismatch");expect(resume).not.toHaveBeenCalled();
  let current=(await sessions.get(reviewed.agent_session_id))!;await sessions.save({...approved,revision:current.revision+1},current.revision);dependencies.savedSnapshots!.loadForTask=async()=>snapshot;
  const liveBusy=vi.fn(async()=>{throw Object.assign(Error("original host busy"),{code:"EXECUTION_BUSY"});});dependencies.kernel.resume=liveBusy;
  await expect(entry.resume(taskId,admission.task_session_id)).rejects.toMatchObject({code:"EXECUTION_BUSY"});expect(liveBusy).toHaveBeenCalledExactlyOnceWith(taskId);expect(starts).toBe(1);dependencies.kernel.resume=resume;
  await entry.resume(taskId,admission.task_session_id);expect(resume).toHaveBeenCalledExactlyOnceWith(taskId);expect(starts).toBe(1);expect(pins.at(-1)).toEqual({ids:[taskId],scope:"agent-interactive",options:{recoverySnapshot:snapshot}});expect(await entry.admissions.get(admission.operation_id)).toEqual(admission);
  const original=runs.get(taskId)!;runs.delete(taskId);await entry.controller.recover(admission.task_session_id,admission.operation_id);expect((await entry.sessions.get(admission.task_session_id))!.operations[0]!.status).toBe("unknown");runs.set(taskId,original);
  await entry.resume(taskId,admission.task_session_id);expect(resume).toHaveBeenCalledTimes(1);expect(starts).toBe(1);
  await entry.cancel(taskId);await expect(entry.resume(taskId,admission.task_session_id)).rejects.toThrow();expect(resume).toHaveBeenCalledTimes(1);
 }finally{await rm(root,{recursive:true,force:true});}
});
it.each(["pipeline", "batch", "invalid_batch"])("admits the stored %s approval through real shared owners and replays once", async kind => {
  const root = await mkdtemp(join(tmpdir(), "desktop-plan-entry-"));
  try {
    const sessions = new FileAgentSessionStore(root);
    const session = agentSessionSchema.parse({
      ...(kind !== "pipeline" ? batchPlannedSession("d".repeat(64), kind === "invalid_batch" ? [] : undefined) : plannedSession()),
      revision: 0
    });
    await sessions.save(session, null);
    const metadata = new FileTaskSessionStore(root);
    const clock = {
      now: () => new Date(NOW)
    };
    let starts = 0;
    let validates = 0;
    let childStarts = 0;
    let releases = 0;
    const entry = new DesktopCreationEntry({
      root,
      clock,
      metadata,
      workspaces: {
        async load(task_id) {
          return {
            schema_version: 1,
            task_id,
            display_title: "Film",
            output_policy: "global",
            created_at: NOW,
            updated_at: NOW
          };
        }
      },
      tasks: {
        async loadRun() {
          return undefined;
        },
        async loadMetadata() {
          return undefined;
        }
      },
      artifacts: {
        async list() {
          return [];
        },
        async get() {
          return undefined;
        }
      },
      kernel: {
        async cancel() {},
        startWithAcceptance() {
          childStarts++;
          return {
            accepted: Promise.resolve(),
            completion: Promise.resolve()
          };
        }
      },
      snapshots: {
        async retainForTasks() {
          return {
            async activate() {},
            async release() {
              releases++;
            }
          };
        }
      }
    });
    const adapter = new planEntry.DesktopCreationPlanEntry({
      entry,
      sessions,
      async revalidate(value) {
        validates++;
        return value.bundle!;
      },
      workspace: {
        async bindBeforeStart() {}
      },
      delegate: {
        async start() {
          starts++;
          return {
            pipeline_task_id: planEntry.approvedTaskId(session.bundle!.bundle_digest)
          };
        }
      },
      batch: {
        async lookup() {
          return {
            status: "running"
          };
        },
        async cancel() {
          return {
            status: "running"
          };
        }
      }
    });
    const decision = {
      schema_version: 1 as const,
      decision: "approved" as const,
      agent_session_id: SESSION_ID,
      approval_id: "approval_1",
      budget: BUDGET,
      bundle_digest: session.bundle!.bundle_digest,
      context_digest: session.bundle!.context_digest,
      plan_id: session.bundle!.plan_id
    };
    if (kind === "invalid_batch") {
      await expect(adapter.approve(decision)).rejects.toThrow();
      expect(starts).toBe(0);
      expect((await metadata.list({
        limit: 10
      })).items).toEqual([]);
      return;
    }
    const first = await adapter.approve(decision);
    const second = await adapter.approve(decision);
    expect(first.pipeline_task_id).toBe(second.pipeline_task_id);
    expect(starts).toBe(1);
    expect(validates).toBe(1);
    expect(releases).toBe(kind === "pipeline" ? 1 : 0);
    const linked = (await metadata.list({
      limit: 10
    })).items[0]!;
    const state = (await entry.sessions.get(linked.task_session_id))!;
    expect(state.operations).toHaveLength(1);
    expect(state.session.confirmations).toEqual([]);
    const admission = await entry.admissions.get(state.operations[0]!.id);
    expect(admission?.budget).toEqual({max_calls:decision.budget.max_tool_calls,max_cost_microunits:0});
    expect(admission?.estimated_cost).toEqual({kind:"unknown"});
    expect(admission?.source).toMatchObject({
      kind: "approved_plan",
      approval_id: "approval_1",
      bundle: session.bundle
    });
    await expect(adapter.approve({
      ...decision,
      bundle_digest: "f".repeat(64)
    })).rejects.toThrow();
    expect(starts).toBe(1);
    if (kind === "batch") {
      const childId = `task_${createHash("sha256").update(`${session.bundle!.bundle_digest}:child-0`).digest("hex").slice(0, 26)}`;
      const pin = entry.prepareBatchChildren([childId], undefined, "agent-interactive", first.pipeline_task_id!);
      const request = {
        schema_version: 1 as const,
        pipeline_id: "standard",
        pipeline_version: "1.0.0" as const,
        input: createStandardInput(createBatchChildRequest(batchInput().configuration,"first",undefined),{defaultTemplate:batchInput().configuration.template})
      };
      await entry.startBatchChild(childId, pipelineRequestSchema.parse(request), pin);
      expect(childStarts).toBe(1);
      const childMeta = (await metadata.list({
        limit: 10
      })).items.find(item => item.run_task_ids.includes(childId))!;
      const childState = (await entry.sessions.get(childMeta.task_session_id))!;
      const childAdmission = await entry.admissions.get(childState.operations[0]!.id);
      expect(childAdmission?.batch_parent).toEqual({
        operation_id: admission!.operation_id,
        task_id: first.pipeline_task_id,
        bundle_digest: session.bundle!.bundle_digest,
        child_index: 0
      });
    }
  } finally {
    await rm(root, {
      recursive: true,
      force: true
    });
  }
});
it.each(["before", "during", "continue_during", "interrupted_stale", "interrupted_current", "pre_admission_retry", "legacy_prebinding", "stale_source_projection"])("preserves task plan ownership across %s approval validation", async when => {
  const {
    CreationTaskSessionService
  } = await import("../../src/utility/task-session/creation-service.js");
  const root = await mkdtemp(join(tmpdir(), "creation-plan-origin-"));
  try {
    let sessions = new FileAgentSessionStore(root);
    const session = agentSessionSchema.parse({
      ...plannedSession(),
      revision: 0
    });
    await sessions.save(session, null);
    let metadata = new FileTaskSessionStore(root);
    const clock = {
      now: () => new Date(NOW)
    };
    let starts = 0;
    let entry = new DesktopCreationEntry({
      root,
      clock,
      metadata,
      workspaces: {
        async load(task_id) {
          return {
            schema_version: 1,
            task_id,
            display_title: "Film",
            output_policy: "global",
            created_at: NOW,
            updated_at: NOW
          };
        }
      },
      tasks: {
        async loadRun() {
          return undefined;
        },
        async loadMetadata() {
          return undefined;
        }
      },
      artifacts: {
        async list() {
          return [];
        },
        async get() {
          return undefined;
        }
      },
      kernel: {
        async cancel() {},
        startWithAcceptance() {
          throw Error("unexpected raw start");
        }
      },
      snapshots: {
        async retainForTasks() {
          return {
            async activate() {},
            async release() {}
          };
        }
      }
    });
    let calls = 0;
    let rejectPreparation = when === "pre_admission_retry";
    const bundle = session.bundle!;
    const result = {
      agent_session_id: session.agent_session_id,
      status: "awaiting_approval",
      plan: {
        approval_points: [],
        budget: BUDGET,
        bundle_digest: bundle.bundle_digest,
        context_digest: bundle.context_digest,
        plan_id: bundle.plan_id,
        capability_selections: [],
        capability_requirements: [],
        citations: [],
        estimates: bundle.plan.estimates,
        output_kinds: ["video"],
        pipeline: bundle.plan.pipeline,
        skill: bundle.skill,
        steps: bundle.plan.steps.map(({
          version: _version,
          ...step
        }) => step),
        warnings: []
      }
    };
    let service = new CreationTaskSessionService({
      entry,
      metadata,
      clock,
      planner: {
        async recoverGenerate(_trigger, _signal, origin) { await origin.check(); return result; },
        async plan() {
          calls++;
          return result;
        },
        async get() {
          const saved = await sessions.get(session.agent_session_id);
          if (saved?.status === "failed" && saved.error) return {...result,status:saved.status,error:saved.error,original_generate:originalGenerate};
          return result;
        },
        async approve() {
          throw Error("unexpected approval route");
        },
        async reject() {
          throw Error("unexpected rejection");
        },
        async cancel() {
          throw Error("unexpected cancellation");
        }
      }
    });
    const id = `task_session_${"p".repeat(26)}`;
    const created = await service.createAgent({
      schema_version: 1,
      task_session_id: id,
      idempotency_key: `task_session_operation_${"a".repeat(26)}`,
      display_title: "Film",
      output_policy: "global",
      initial_message: "Create the original film"
    });
    const interrupted = when.startsWith("interrupted_");
    const agentKey = `agent_${createHash("sha256").update(session.agent_session_id).digest("hex")}`;
    const writeRecord = agentRecords.writeAgentRecord;
    const publicationFailure = interrupted ? vi.spyOn(agentRecords, "writeAgentRecord").mockImplementation(async (...args) => {
      await writeRecord(...args);
      // Preserve the first durable write, then make the AgentSession index path
      // invalid so the actual guarded filesystem read/write fails at publication.
      if (args[0] === root && args[1] === "creation-planning-v2" && args[2].startsWith("result_")) {
        await mkdir(join(root, "creation-planning-v2", recordFileName(agentKey)));
      }
    }) : undefined;
    const originalGenerate = {
      schema_version: 1 as const,
      task_session_id: id,
      expected_revision: created.revision,
      idempotency_key: `task_session_operation_${"b".repeat(26)}`
    };
    const generating = service.generate({ ...originalGenerate, host_selection: schemaPlanningSelectionFixture({ schema_version: 1, kind: "task_session_generate", workspace: { display_title: "Film", output_policy: "global" }, generate: originalGenerate }) });
    if (interrupted) {
      await expect(generating).rejects.toThrow("record_quarantined");
      publicationFailure?.mockRestore();
      expect(await entry.planning.getResult(`task_session_operation_${"b".repeat(26)}`)).toBeDefined();
      expect(await readAgentRecord(root, "creation-planning-v2", agentKey, value => value, () => agentKey)).toBeUndefined();
      expect((await metadata.get(id))?.agent_session_ids).toEqual([]);
      metadata = new FileTaskSessionStore(root);
      sessions = new FileAgentSessionStore(root);
      entry = new DesktopCreationEntry({ ...entry.dependencies, metadata });
      service = new CreationTaskSessionService({ ...service.dependencies, entry, metadata });
    } else await generating;
    const originalResult = await entry.planning.getResult(`task_session_operation_${"b".repeat(26)}`);
    const invalidate = async () => {
      await service.send({
        schema_version: 1,
        task_session_id: id,
        expected_revision: (await metadata.get(id))!.revision,
        idempotency_key: `task_session_operation_${"c".repeat(26)}`,
        message: "Revise the film"
      });
      const current = (await entry.sessions.get(id))!;
      await entry.sessions.reviseDocument({
        task_session_id: id,
        expected_revision: current.revision,
        operation_id: "edit_after_plan",
        document: videoCreationDocumentSchema.parse({
          ...current.document,
          revision: current.document.revision + 1,
          brief: {
            ...current.document.brief,
            objective: "Revised film"
          }
        })
      });
    };
    if (when === "before" || when === "interrupted_stale") await invalidate();
    const adapter = new planEntry.DesktopCreationPlanEntry({
      entry,
      sessions,
      async revalidate(value) {
        if (rejectPreparation) throw Error("original_preparation_unavailable");
        if (when === "stale_source_projection") {
          const {assertCreationPlanningWorkAuthoring} = await import("../../../../packages/agent-planning/src/creation-work-authoring.js");
          assertCreationPlanningWorkAuthoring({schema_version:1,id:"work",revision:2,output:{schema_version:1,width:1920,height:1080,fps:{numerator:30,denominator:1},duration_frames:150,duration_tolerance_frames:0},shots:[{id:"river",duration_frames:150,locked:{visual:true,caption:false,duration:false}}]},
            {schema_version:1,narration:false,visual_kind:"video",shots:[{id:"river",visual_kind:"video",source_work:{id:"footage",revision:1}}]});
        }
        if (when === "during") await invalidate();
        return value.bundle!;
      },
      workspace: {
        async bindBeforeStart() {}
      },
      delegate: {
        async start() {
          starts++;
          return {
            pipeline_task_id: planEntry.approvedTaskId(bundle.bundle_digest)
          };
        }
      },
      batch: {
        async lookup() {
          return {
            status: "running"
          };
        },
        async cancel() {
          return {
            status: "running"
          };
        }
      }
    });
    const decision = {
      schema_version: 1,
      decision: "approved",
      agent_session_id: session.agent_session_id,
      approval_id: "approval_original",
      budget: BUDGET,
      bundle_digest: bundle.bundle_digest,
      context_digest: bundle.context_digest,
      plan_id: bundle.plan_id
    } as const;
    const taskId = planEntry.approvedTaskId(bundle.bundle_digest);
    if (when === "legacy_prebinding") {
      const review = (await metadata.get(id))!;
      await metadata.save({...review,phase:"running",run_task_ids:[taskId],revision:review.revision+1},review.revision);
      const detail = await service.get({schema_version:1,task_session_id:id});
      expect(detail).toMatchObject({phase:"awaiting_approval",runs:[],plan:{plan_id:bundle.plan_id}});
      const list = await service.list({schema_version:1,page_size:10});
      expect(list.items[0]).toMatchObject({phase:"awaiting_approval",run_count:0});
      const realRun = vi.spyOn(entry.dependencies.tasks,"loadRun").mockResolvedValue({
        schema_version:1,task_id:taskId,pipeline_id:"standard",pipeline_version:"1.0.0",status:"running",provider_invocation_scope:"agent-interactive",created_at:NOW,updated_at:NOW
      });
      try {
        expect((await service.get({schema_version:1,task_session_id:id})).runs).toMatchObject([{task_id:taskId,status:"running"}]);
      } finally { realRun.mockRestore(); }
    }
    if (when === "pre_admission_retry") {
      const review = await metadata.get(id);
      await expect(adapter.approve(decision)).rejects.toThrow("original_preparation_unavailable");
      expect(await metadata.get(id)).toEqual(review);
      expect(starts).toBe(0);
      expect(await entry.originalAdmission(taskId)).toBeUndefined();
      rejectPreparation = false;
    }
    if (when === "stale_source_projection") {
      const result = await adapter.approve(decision);
      expect(result).toMatchObject({status:"failed",error:{code:"stale_context",diagnostic:{stage:"plan_validation"}}});
      const detail = await service.get({schema_version:1,task_session_id:id});
      expect(detail).not.toHaveProperty("plan");
      expect(detail).toMatchObject({phase:"conversing",runs:[],planning_failure:{error:{code:"stale_context"}}});
      expect(starts).toBe(0);
      expect(await entry.originalAdmission(taskId)).toBeUndefined();
      return;
    }
    if (when === "continue_during") {
      const setPolicy = entry.sessions.setPolicy.bind(entry.sessions);
      vi.spyOn(entry.sessions, "setPolicy").mockImplementationOnce(async (...args) => {
        const receipt = await setPolicy(...args);
        const state = (await entry.sessions.get(id))!;
        const before = await entry.journal.readHead(id);
        const progress = await service.creationContinue({
          schema_version: 1, task_session_id: id, operation_id: `task_session_operation_${"c".repeat(26)}`,
          expected_revision: state.revision, document_revision: state.document.revision,
        });
        expect(progress.task_session_id).toBe(id);
        expect(await entry.journal.readHead(id)).toEqual(before);
        return receipt;
      });
    }
    const approving = adapter.approve(decision);
    const shouldStart = ["continue_during", "interrupted_current", "pre_admission_retry", "legacy_prebinding"].includes(when);
    if (shouldStart) {
      await expect(approving).resolves.toMatchObject({ status: "started" });
      expect(starts).toBe(1);
      const state = (await entry.sessions.get(id))!;
      expect(state.operations).toHaveLength(1);
      expect((await entry.admissions.get(state.operations[0]!.id))?.task_session_id).toBe(id);
      expect(state.session.confirmations).toEqual([]);
    } else {
      await expect(approving).rejects.toThrow("creation_plan_origin_stale");
      expect(starts).toBe(0);
      expect((await entry.sessions.get(id))?.operations).toEqual([]);
    }
    expect(calls).toBe(1);
    expect(await entry.planning.getResult(`task_session_operation_${"b".repeat(26)}`)).toEqual(originalResult);
    expect((await metadata.list({ limit: 10 })).items.map(item => item.task_session_id)).toEqual([id]);
    expect((await sessions.get(session.agent_session_id))?.bundle).toEqual(bundle);
    expect((await entry.sessions.get(id))?.document.revision).toBe(shouldStart ? 0 : 1);
  } finally {
    vi.restoreAllMocks();
    await rm(root, {
      recursive: true,
      force: true
    });
  }
});

it("prepares fresh approved work through actual Access only after the original approval admission",async()=>{
 const {packagedCreationFixture}=await import("./packaged-creation-fixture.js"),f=await packagedCreationFixture({originalDeadlineMs:120_000});let passed=false;
 try{
  const {DesktopAgentExecutionStartPort}=await import("../../src/utility/agent/execution-start-port.js");
  const sessions=new FileAgentSessionStore(f.root),reviewed=agentSessionSchema.parse({...reviewedSession("fixture"),revision:0});expect(await sessions.save(reviewed,null)).toBe(true);
  const workspace={bindBeforeStart:async(_key:string,id:string)=>{if(!await f.workspaces.load(id))await f.workspace(id);}};
  const delegate=new DesktopAgentExecutionStartPort({batches:{start:async()=>{throw Error("not_batch");}},tasks:{cancel:f.entry.dependencies.kernel.cancel,start:(id,request,options)=>f.entry.startApprovedKernel(id,request,options)},workspace:{...workspace,ownsRollback:(_value):_value is object=>false,retryRollback:async()=>{throw Error("no_rollback");}}});
  const plans=new planEntry.DesktopCreationPlanEntry({entry:f.entry,sessions,revalidate:async session=>session.bundle!,workspace,delegate,batch:{lookup:async()=>undefined,cancel:async()=>undefined}});
  const bundle=reviewed.bundle!,decision={schema_version:1 as const,decision:"approved" as const,agent_session_id:reviewed.agent_session_id,approval_id:"approval_actual_access",budget:bundle.plan.budget,bundle_digest:bundle.bundle_digest,context_digest:bundle.context_digest,plan_id:bundle.plan_id};
  await plans.approve(decision);const id=planEntry.approvedTaskId(bundle.bundle_digest),admission=(await f.entry.originalAdmission(id))!,state=(await f.entry.sessions.get(admission.task_session_id))!;
  expect(admission.document.resource_bindings).toHaveLength(1);
  const style=admission.document.resource_bindings[0]!;
  expect(style.dependencies).toEqual(expect.arrayContaining([expect.objectContaining({id:"onepix-neutral.layout"}),expect.objectContaining({id:"onepix-neutral.brand"})]));
  expect(admission.resource_selection_intent?.style_pins).toEqual([style.ref,...(style.dependencies??[])]);
  expect(admission.source).toMatchObject({kind:"approved_plan",approval_id:decision.approval_id,bundle});expect(admission.resource_selection_intent).toBeDefined();expect(state.operations[0]!.resource_versions).toEqual(admission.document.resource_bindings);expect(state.session.confirmations).toEqual([]);expect(f.submissions[0]!.options).toMatchObject({provider_invocation_scope:"agent-interactive"});
  const counts=f.stats();await plans.approve(decision);expect(f.stats()).toEqual(counts);expect(await f.entry.admissions.get(admission.operation_id)).toEqual(admission);passed=true;
 }finally{await f.close(passed);}
},150_000);

it.each(["exact", "cold_admission", "cold_unknown", "missing", "changed_goal", "foreign_selection"])("restores %s durable approval binding through original attachment authority", async mode => {
 const {canonicalJson}=await import("@onepix/agent-planning");
 const {FilePlanningAttachmentStore,FileDocumentStore}=await import("@onepix/persistence");
 const {AgentWorkspaceBindingStore}=await import("../../src/utility/agent/service.js");
 const {DesktopPlanningGuidance}=await import("../../src/utility/resources/planning-guidance.js");
 const root=await realpath(await mkdtemp(join(tmpdir(),"approved-binding-")));
 try{
  const sessions=new FileAgentSessionStore(root),attachments=new FilePlanningAttachmentStore(root),documents=new FileDocumentStore(root);
  const workspace={display_title:"Original Film",output_policy:"global" as const};
  const owner={schema_version:1 as const,owner_id:"original_owner",owner_token:"a".repeat(64),scope:{kind:"global" as const},workspace_digest:"b".repeat(64),created_at:NOW};
  await attachments.createOwner(owner);
  const original={schema_version:1 as const,kind:"agent_plan" as const,plan_operation_id:"original_plan",workspace,request:GOAL};
  const selection=await attachments.admitSelection(owner,"original_plan",original,[],documents);
  const submission=await attachments.reservePlanningSubmission(selection,original,GOAL,documents);
  const goal={...GOAL,source_guidance_context:{scope:owner.scope,attachment_selection:{owner_id:owner.owner_id,plan_operation_id:selection.plan_operation_id,selection_digest:selection.selection_digest}}};
  let session=agentSessionSchema.parse({...plannedSession(),agent_session_id:submission.agent_session_id,bundle:{...plannedSession().bundle!,agent_session_id:submission.agent_session_id},revision:0,goal_request:goal,authoritative_goal_digest:createHash("sha256").update(canonicalJson(goal)).digest("hex"),planning_admission:submission.admission});
  if(mode==="missing"){const {planning_admission:_removed,...rest}=session;session=agentSessionSchema.parse(rest);}
  if(mode==="changed_goal")session=agentSessionSchema.parse({...session,goal_request:{...goal,goal:"Changed"}});
  if(mode==="foreign_selection")session=agentSessionSchema.parse({...session,goal_request:{...goal,source_guidance_context:{...goal.source_guidance_context,attachment_selection:{...goal.source_guidance_context.attachment_selection,owner_id:"foreign_owner"}}}});
  await sessions.save(session,null);
  const guidance=new DesktopPlanningGuidance({attachments,documents,sessions,tasks:{async get(){return undefined;}},projectExists:async()=>false,signal:new AbortController().signal,sources(){throw Error("No source access required");}});
  const {FsTaskWorkspaceStore,FsTaskStore,FsProviderSnapshotStore}=await import("@onepix/persistence");
  const workspaces=new FsTaskWorkspaceStore(root);
  const saved:import("@onepix/domain").TaskWorkspaceRecordV1[]=[];
  const openWorkspace=()=>new AgentWorkspaceBindingStore({sessions,clock:{now:()=>NOW},workspaces:{load:id=>workspaces.load(id),async createOwned(record){saved.push(record);return workspaces.createOwned(record);},deleteIfOwned:proof=>workspaces.deleteIfOwned(proof)}});
  const binding=openWorkspace();
  if(!["exact","cold_admission","cold_unknown"].includes(mode)){
   await expect(binding.restorePlan(session,guidance)).rejects.toThrow();expect(saved).toEqual([]);
   await expect(binding.bindBeforeStart(session.bundle!.bundle_digest,planEntry.approvedTaskId(session.bundle!.bundle_digest))).rejects.toThrow("agent_workspace_binding_missing");return;
  }
  await binding.restorePlan(session,guidance);
  await binding.bindBeforeStart(session.bundle!.bundle_digest,planEntry.approvedTaskId(session.bundle!.bundle_digest));
  await binding.restorePlan(session,guidance);
  await binding.bindBeforeStart(session.bundle!.bundle_digest,planEntry.approvedTaskId(session.bundle!.bundle_digest));
  expect(saved).toHaveLength(1);expect(saved[0]).toMatchObject(workspace);
  const {NativeExecutionOwnership}=await import("../../../../packages/node-engine/src/execution-ownership.js");
  const {DesktopAgentExecutionStartPort}=await import("../../src/utility/agent/execution-start-port.js");
  await mkdir(createOnePixUserDataLayoutFromRoot(join(root, ".onepix"), onePixPathFlavorForPlatform(process.platform)).dataRoot,{recursive:true});
  const options={onePixRoot:join(root,".onepix"),executionMode:"development" as const,nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)},executionOwner=new NativeExecutionOwnership(options),other=new NativeExecutionOwnership(options);
  const finish=Promise.withResolvers<void>();let starts=0,restorations=0;
  const snapshot=createProviderConfigSnapshot({schema_version:6,revision:1,profiles:[],defaults:{},agent_defaults:{}});
  const {verifyProviderConfigSnapshot}=await import("@onepix/provider-adapters");
  const tasks=new FsTaskStore(root),snapshots=new FsProviderSnapshotStore(root,{verify:verifyProviderConfigSnapshot});
  let entry=new DesktopCreationEntry({root,ownership:executionOwner,sourceTasksRoot:root,clock:{now:()=>new Date(NOW)},metadata:new FileTaskSessionStore(root),
   workspaces,tasks,artifacts:{async list(){return [];},async get(){return undefined;}},
   savedSnapshots:snapshots,
   snapshots:{async retainForTasks(ids){return {snapshot,async activate(){await Promise.all(ids.map(id=>snapshots.saveForTask(id,snapshot)));},async release(){}};}},
   kernel:{async cancel(){finish.resolve();},startWithAcceptance(task_id,request,options){starts++;return {accepted:tasks.saveRun({schema_version:1,task_id,created_at:NOW,updated_at:NOW,
    status:"running",pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,provider_invocation_scope:options!.provider_invocation_scope!,origin:options!.origin!}),completion:finish.promise};}}
  });
  const {AgentTaskResourceUsageRecorder}=await import("../../../../packages/node-engine/src/internal/utility/task-resource-usage.js");
  const {FsTaskResourceUsageStore}=await import("@onepix/persistence");
  const usage=new FsTaskResourceUsageStore(root);
  const openPlan=(workspace:InstanceType<typeof AgentWorkspaceBindingStore>,dropBinding=false)=>{
   const recorder=new AgentTaskResourceUsageRecorder({clock:{now:()=>0},epoch_id:`task_usage_epoch_${"a".repeat(26)}`,store:usage});
   const delegate=new DesktopAgentExecutionStartPort({workspace:dropBinding?openWorkspace():workspace,resourceUsage:recorder,tasks:{async cancel(){finish.resolve();},start:(...args)=>entry.startApprovedKernel(...args)},batches:{start(){throw Error("No batch");}}});
   return new planEntry.DesktopCreationPlanEntry({entry,sessions,workspace,delegate,revalidate:async current=>current.bundle!,restore:async(current,signal)=>{
    restorations++;await workspace.restorePlan(current,guidance,signal);recorder.restoreAuthenticatedPlan(current.agent_session_id,current.bundle!.bundle_digest);
   },batch:{async lookup(){throw Error("No batch");},async cancel(){throw Error("No batch");}}});
  };
  let adapter=openPlan(binding,mode==="cold_unknown");
  const decision={schema_version:1 as const,decision:"approved" as const,agent_session_id:session.agent_session_id,approval_id:"approval_saved",budget:BUDGET,bundle_digest:session.bundle!.bundle_digest,context_digest:session.bundle!.context_digest,plan_id:session.bundle!.plan_id};
  const taskId=planEntry.approvedTaskId(decision.bundle_digest),held=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const foreign=other.withTask(taskId,new AbortController().signal,async()=>{held.resolve();await release.promise;});void foreign.catch(held.reject);await held.promise;
  try{await expect(adapter.approve(decision)).rejects.toMatchObject({code:"EXECUTION_BUSY"});expect(restorations).toBe(0);expect(starts).toBe(0);}finally{release.resolve();await foreign;}
  try{
   if(mode==="cold_admission"){
    const stop=vi.spyOn(entry.sessions,"setPolicy").mockRejectedValueOnce(Error("host_stopped_after_admission"));
    await expect(adapter.approve(decision)).rejects.toThrow("host_stopped_after_admission");stop.mockRestore();
    expect(await entry.originalAdmission(taskId)).toBeDefined();expect(starts).toBe(0);expect(await usage.load(taskId)).toBeUndefined();
    entry=new DesktopCreationEntry(entry.dependencies);
    adapter=openPlan(openWorkspace());
    await expect(adapter.approve({...decision,approval_id:"different_approval"})).rejects.toThrow("creation_approval_identity_conflict");
    expect(restorations).toBe(1);
   }
   if(mode==="cold_unknown"){
    const stopped=await adapter.approve(decision);expect(stopped.status).toBe("started");expect(starts).toBe(0);
    const frozen=(await entry.originalAdmission(taskId))!;
    expect((await entry.sessions.get(frozen.task_session_id))?.operations[0]).toMatchObject({status:"unknown",outcome:{status:"unknown"}});
    expect(await tasks.loadRun(taskId)).toBeUndefined();expect(await usage.load(taskId)).toBeUndefined();
    entry=new DesktopCreationEntry(entry.dependencies);adapter=openPlan(openWorkspace());
    expect(await entry.lookup(frozen)).toMatchObject({status:"unknown"});expect(starts).toBe(0);
    const trace=join(root,taskId,"run.json.bad");
    await writeFile(trace,"unverified prior run");
    try{
      await adapter.approve(decision);
      expect(starts).toBe(0);expect(await usage.load(taskId)).toBeUndefined();
      expect((await entry.sessions.get(frozen.task_session_id))?.operations[0]?.status).toBe("unknown");
    }finally{await rm(trace);}
   }
   if(mode==="cold_admission"){
    const frozen=(await entry.originalAdmission(taskId))!;
    const replay=entry.resume(taskId,frozen.task_session_id);
    try{
      await Promise.race([replay,expect.poll(()=>starts,{timeout:10000}).toBe(1)]);
      await expect(other.withTask(taskId,new AbortController().signal,async()=>{})).rejects.toMatchObject({code:"EXECUTION_BUSY"});
    }finally{finish.resolve();await replay;}
    expect(await entry.originalAdmission(taskId)).toEqual(frozen);
   }else{
    const accepted=await adapter.approve(decision);expect(accepted.status).toBe("started");
   }
   expect(await sessions.get(session.agent_session_id)).toMatchObject({status:"started",pipeline_task_id:taskId});
   expect(starts).toBe(1);
   expect(restorations).toBeGreaterThanOrEqual(mode==="exact"?1:2);
   expect(await usage.load(taskId)).toBeDefined();expect(saved).toHaveLength(1);
   const metadata=(await entry.dependencies.metadata.list({limit:10})).items[0]!;
   if(mode!=="cold_admission"){
    await expect(other.withTask(taskId,new AbortController().signal,async()=>{})).rejects.toMatchObject({code:"EXECUTION_BUSY"});
    await expect(other.withSession(metadata.task_session_id,new AbortController().signal,async()=>{})).rejects.toMatchObject({code:"EXECUTION_BUSY"});
   }
  }finally{finish.resolve();await executionOwner.settle();}
  await expect(other.withTask(taskId,new AbortController().signal,async()=>"released")).resolves.toBe("released");
  if(mode==="cold_unknown"){
    entry=new DesktopCreationEntry(entry.dependencies);adapter=openPlan(openWorkspace());
    expect((await adapter.approve(decision)).pipeline_task_id).toBe(taskId);
    expect(starts).toBe(1);
  }

 }finally{await rm(root,{recursive:true,force:true});}
});
