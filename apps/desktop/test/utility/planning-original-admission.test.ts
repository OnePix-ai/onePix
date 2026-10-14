import { expect, test } from "vitest";
import { join } from "node:path";
import { agentPlanRequestHostSchema, agentAvailabilitySchema } from "@onepix/contracts";
import { AgentPlanningCoordinator } from "@onepix/agent-planning";
import { FileAgentSessionStore, FileDocumentStore, FilePlanningAttachmentStore } from "@onepix/persistence";
import { AgentDocumentGrantReader, AgentDocumentImportService } from "../../src/main/agent-document-import-service.js";
import { AgentUtilityService } from "../../src/utility/agent/service.js";
import { DesktopPlanningGuidance } from "../../src/utility/resources/planning-guidance.js";
import { CleanupProducerTracker } from "../../../../tests/support/configuration-cleanup-producer-tracking.js";
import { installCleanupNativeEvidence, runCleanupOwnerOperation } from "../../../../tests/support/configuration-cleanup-native-evidence.js";

test("actual Utility claims original before readiness/defaults and duplicate or unknown admissions perform zero recapture or model effects", async () => {
  const h = await installCleanupNativeEvidence("utility-original-admission", { evidence_root: ".superpowers/sdd/2026-09-07-creation-resource-integration/configuration-cleanup/fix1/failed-fixtures" });
  let service: AgentUtilityService | undefined;
  const producers = new CleanupProducerTracker();
  await runCleanupOwnerOperation(h, async () => {
  try {
    const root = join(h.path, "store");
    const attachments = new FilePlanningAttachmentStore(root);
    const documents = new FileDocumentStore(root);
    const sessions = new FileAgentSessionStore(root);
    const workspace = { display_title: "Original", output_policy: "global" as const };
    const main = new AgentDocumentImportService({
      attachments, documents, nextOwner: () => ({owner_id: "original", owner_token: "a".repeat(64)}),
      nextDocumentId: () => "unused", now: () => "2026-09-30T00:00:00Z",
      resolveWorkspace: async () => ({scope: {kind: "global"}, workspace_digest: "b".repeat(64)}),
      reader: new AgentDocumentGrantReader({
        dialog: {showOpenDialog: async () => { throw Error("No picker authorized"); }},
        nextGrantId: () => `agent_grant_${"a".repeat(32)}`, now: () => Date.now(),
      }),
    });
    const owner = await main.beginDraft({workspace});
    const originalRequest = {workspace, request: {
      schema_version: 1, goal: "Original request", managed_tools: { max_calls: 1, tools: ["code_interpreter"] }, budget: {
        max_approval_points: 0, max_cost_microunits: 0, max_time_ms: 1000, max_tool_calls: 1,
      }, capability_requirements: [], constraints: {}, context_scopes: [{kind:"user",id:"global"}],
      desired_artifact_kinds: ["video"], prompt_version: "1.0.0", skill_set_version: "1.0.0",
    }};
    const selection = await main.admitPlanningRequest({
      owner, plan_operation_id: "original_plan", receipts: [], original_request: originalRequest,
    });
    const request = agentPlanRequestHostSchema.parse({...originalRequest, host_selection: selection});
    let providerAvailable = true;
    let expectedSessionCount = 1;
    let readiness = 0;
    let defaults = 0;
    let prepares = 0;
    let models = 0;
    let sourceReads = 0;
    const posted: import("@onepix/contracts").UtilityEvent[] = [];
    const unavailable = async (): Promise<never> => { throw Error("Unexpected operation"); };
    const guidance = new DesktopPlanningGuidance({
      attachments, documents, sessions,
      sources: () => { sourceReads++; throw Error("No resource pages requested by this controlled preparer"); },
      tasks: {get: async () => undefined}, projectExists: async () => false,
      signal: new AbortController().signal,
    });
    const coordinator = new AgentPlanningCoordinator({
      clock: {now: () => "2026-09-30T00:00:00Z"},
      ids: {nextSessionId: () => {throw Error("Must use original deterministic ID");}},
      sessions,
      preparer: {prepare: async (_goal, id) => {
        prepares++;
        const retained = await sessions.get(id);
        expect(retained?.planning_admission?.original_request).toEqual(selection.host_request);
        expect(retained?.authoritative_goal_digest).toMatch(/^[a-f0-9]{64}$/u);
        throw Error("Controlled prepare stop");
      }},
      runtime: {plan: async () => {models++; throw Error("Unexpected model effect");}},
      normalizer: {normalize: unavailable}, validator: {validate: unavailable,revalidateBundle: unavailable},
      validation: {current: unavailable}, start: {start: unavailable,retryPending: unavailable},
      trace: {append: unavailable},
    });
    const originalCancel = coordinator.cancel.bind(coordinator);
    coordinator.cancel = (...args) => producers.track(originalCancel(...args));
    service = new AgentUtilityService({
      sourceGuidance: guidance, coordinator, sessions, clock: {now: () => "2026-09-30T00:00:00Z"},
      documents: {deleteDocument: unavailable}, execution: {dispose: () => undefined},
      nextOwnerToken: () => `agt_owner_${"c".repeat(64)}`, publish: event => posted.push(event),
      workspace: {capturePlan: () => {throw Error("Failed planning cannot capture approval");}},
      runtime: {
        availability: async () => {
          readiness++;
          expect(await sessions.list()).toHaveLength(expectedSessionCount);
          if (!providerAvailable) return agentAvailabilitySchema.parse({available:false,reason:"provider_unavailable"});
          return agentAvailabilitySchema.parse({available:true,capability_defaults:{},
            capability_catalog:[{alias:"Fixture",capabilities:["text"],model_display_name:"Fixture",
              model_id:"fixture",profile_id:`provider_profile_${"0".repeat(26)}`,
              provider_display_name:"Fixture",provider_id:"deterministic"}],
          });
        },
        managedToolDefaults: async () => {defaults++;expect(await sessions.list()).toHaveLength(expectedSessionCount);return {max_calls:2, tools:["web_search"]};},
      },
    });
    const result = await service.planForTask(request);
    expect(result.status).toBe("failed");
    const retained = await sessions.get(result.agent_session_id);
    expect(retained?.goal_request.managed_tools).toEqual({max_calls:2,tools:["web_search"]});
    expect(retained?.planning_admission?.submitted_goal.managed_tools).toEqual({max_calls:1,tools:["code_interpreter"]});
    expect(retained?.error?.code).toBeDefined();
    expect(retained?.goal_request.source_guidance_context).toEqual({
      scope: selection.scope,
      attachment_selection: {
        owner_id: selection.owner_id, plan_operation_id: selection.plan_operation_id,
        selection_digest: selection.selection_digest,
      },
    });
    await expect(guidance.load(retained!.goal_request, undefined, `agt_${"f".repeat(32)}`))
      .rejects.toThrow("planning_original_source_unknown");
    expect(sourceReads).toBe(0);
    expect({readiness,defaults,prepares,models}).toEqual({readiness:1,defaults:1,prepares:1,models:0});
    expect(await service.planForTask(request)).toEqual(result);
    await expect(service.planForTask({...request,request:{...request.request,goal:"Changed original"}}))
      .rejects.toThrow("planning_original_request_conflict");
    const unknownSelection = await main.admitPlanningRequest({owner,plan_operation_id:"unknown_original",receipts:[],original_request:originalRequest});
    await attachments.reservePlanningSubmission(unknownSelection, unknownSelection.host_request, originalRequest.request, documents);
    await expect(service.planForTask(agentPlanRequestHostSchema.parse({...originalRequest,host_selection:unknownSelection})))
      .rejects.toThrow("planning_original_session_unknown");
    expect({readiness,defaults,prepares,models}).toEqual({readiness:1,defaults:1,prepares:1,models:0});
    await service.handle({
      schema_version: 1, request_id: "original_status", timestamp: "2026-09-30T00:00:00Z", type: "agent.current",
      request: { host_selections: [selection, unknownSelection] },
    });
    const status = posted.findLast(event => event.type === "agent.current");
    expect(status).toMatchObject({ type: "agent.current", current: {
      session: null,
      planning_states: [
        { owner_id: selection.owner_id, plan_operation_id: selection.plan_operation_id, status: "available", session: { agent_session_id: result.agent_session_id, status: "failed" } },
        { owner_id: unknownSelection.owner_id, plan_operation_id: unknownSelection.plan_operation_id, status: "unknown" },
      ],
    } });
    expect({defaults,prepares,models}).toEqual({defaults:1,prepares:1,models:0});
    providerAvailable = false;
    expectedSessionCount = 2;
    const unavailableSelection = await main.admitPlanningRequest({owner,plan_operation_id:"provider_unavailable_original",receipts:[],original_request:originalRequest});
    const unavailableRequest = agentPlanRequestHostSchema.parse({...originalRequest,host_selection:unavailableSelection});
    const refused = await service.planForTask(unavailableRequest);
    expect(refused).toMatchObject({status:"failed",failure_code:"agent_unavailable"});
    const unavailableSubmission = await attachments.getPlanningSubmission(unavailableSelection);
    expect(unavailableSubmission).toBeDefined();
    const unavailableSession = await sessions.get(unavailableSubmission!.agent_session_id);
    expect(unavailableSession?.status).toBe("failed");
    expect(unavailableSession?.planning_admission).toEqual(unavailableSubmission?.admission);
    expect({readiness,defaults,prepares,models}).toEqual({readiness:3,defaults:1,prepares:1,models:0});
    expect(await service.planForTask(unavailableRequest)).toEqual(refused);
    expect({readiness,defaults,prepares,models}).toEqual({readiness:3,defaults:1,prepares:1,models:0});
    // Losing both discovery control and the original submission companion never makes an existing session fresh.
    const { rename, readdir } = await import("node:fs/promises");
    const { recordFileName } = await import("../../../../packages/persistence/src/agent-record-file.js");
    const namespaceRoot = join(root, "planning-attachments-v1");
    const submissionPath = join(namespaceRoot, recordFileName(`submission:${selection.owner_id}:${selection.plan_operation_id}`));
    const controlsPath = join(namespaceRoot, recordFileName(`controls:${selection.owner_id}`));
    await rename(submissionPath, join(h.path, "original-submission-retained.json"));
    await rename(controlsPath, join(h.path, "original-controls-retained.json"));
    const beforeNames = await readdir(namespaceRoot);
    await expect(service.planForTask(request)).rejects.toThrow("planning_original_submission_unknown");
    expect(await readdir(namespaceRoot)).toEqual(beforeNames);
    expect(await sessions.get(result.agent_session_id)).toEqual(retained);
    expect({defaults,prepares,models}).toEqual({defaults:1,prepares:1,models:0});
    service.dispose();
  } finally { service?.dispose(); }
  }, { deadline_ms: 180_000, shutdown: async () => { service?.dispose(); await producers.waitForQuiescence(); } });
});
