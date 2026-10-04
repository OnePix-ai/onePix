import {expect,test} from "vitest";
import {agentIpcChannels,ipcContract,agentPlanRequestIpcSchema} from "../src/index.js";
const workspace={display_title:"Plan",output_policy:"global"};
const owner={owner_id:"planning_original",owner_token:"a".repeat(64)};
const goal={schema_version:1,goal:"Use selected original sources",budget:{max_approval_points:0,max_cost_microunits:0,max_time_ms:1000,max_tool_calls:1},capability_requirements:[],constraints:{},context_scopes:[{kind:"user",id:"global"}],desired_artifact_kinds:["video"],prompt_version:"1.0.0",skill_set_version:"1.0.0"};

test("existing import IPC carries original operation and actual workspace intent while refusing caller scope and source proof",()=>{
 const schema=ipcContract[agentIpcChannels.documentImport].request;
 const original={workspace,operation_id:"import_original",owner};
 expect(schema.parse(original)).toEqual(original);
 expect(schema.safeParse({...original,scope:"project:foreign"}).success).toBe(false);
 expect(schema.safeParse({...original,source_proof:"f".repeat(64)}).success).toBe(false);
});

test("planner IPC carries exact receipt references separately and refuses renderer host binding inside the model goal",()=>{
 const original={workspace,request:goal,planning:{owner,plan_operation_id:"plan_original",receipts:[{operation_id:"import_original",receipt_digest:"b".repeat(64)}]}};
 expect(agentPlanRequestIpcSchema.parse(original)).toEqual(original);
 expect(agentPlanRequestIpcSchema.safeParse({...original,request:{...goal,source_guidance_context:{scope:{kind:"global"}}}}).success).toBe(false);
 expect(agentPlanRequestIpcSchema.safeParse({...original,host_selection:{owner_id:"forged"}}).success).toBe(false);
});

test("neutral original host planning requests distinguish exact agent goal from genuine generate trigger without caller host fields", async () => {
 const schemas=await import("@onepix/agent-contracts");
 const original={kind:"task_session_generate",schema_version:1,workspace,generate:{schema_version:1,task_session_id:`task_session_${"a".repeat(26)}`,idempotency_key:`task_session_operation_${"b".repeat(26)}`,expected_revision:3}};
 expect(schemas.planningOriginalHostRequestSchema.parse(original)).toEqual(original);
 expect(schemas.planningOriginalHostRequestSchema.safeParse({...original,request:goal}).success).toBe(false);
 expect(schemas.planningOriginalHostRequestSchema.safeParse({...original,generate:{...original.generate,owner_token:"a".repeat(64)}}).success).toBe(false);
 expect(schemas.planningOriginalHostRequestSchema.parse({kind:"agent_plan",schema_version:1,plan_operation_id:"original_plan",workspace,request:goal})).toEqual({kind:"agent_plan",schema_version:1,plan_operation_id:"original_plan",workspace,request:goal});
});


test("planning selection requires the original host request and authentic structural branch/task/workspace binding", async () => {
 const {planningAttachmentSelectionSchema}=await import("@onepix/agent-contracts");
 const request={kind:"task_session_generate",schema_version:1,workspace,generate:{schema_version:1,task_session_id:`task_session_${"a".repeat(26)}`,idempotency_key:`task_session_operation_${"b".repeat(26)}`,expected_revision:3}};
 const selection={schema_version:1,owner_id:"original",plan_operation_id:request.generate.idempotency_key,original_request_digest:"c".repeat(64),selection_digest:"d".repeat(64),scope:{kind:"global"},task_session_id:request.generate.task_session_id,receipts:[],host_request:request};
 expect(planningAttachmentSelectionSchema.safeParse(selection).success).toBe(true);
 const {host_request:_,...unproven}=selection;
 expect(planningAttachmentSelectionSchema.safeParse(unproven).success).toBe(false);
 expect(planningAttachmentSelectionSchema.safeParse({...selection,plan_operation_id:"different_operation"}).success).toBe(false);
 expect(planningAttachmentSelectionSchema.safeParse({...selection,task_session_id:`task_session_${"f".repeat(26)}`}).success).toBe(false);
 expect(planningAttachmentSelectionSchema.safeParse({...selection,scope:{kind:"project",project_id:`project_${"f".repeat(26)}`}}).success).toBe(false);
});

test("planning admission keeps submitted goal identity separately from original generate request", async () => {
 const {agentPlanningAdmissionSchema}=await import("@onepix/agent-contracts");
 const original={kind:"task_session_generate",schema_version:1,workspace,generate:{schema_version:1,task_session_id:`task_session_${"a".repeat(26)}`,idempotency_key:`task_session_operation_${"b".repeat(26)}`,expected_revision:3}};
 const selection={schema_version:1,owner_id:"original",plan_operation_id:original.generate.idempotency_key,original_request_digest:"c".repeat(64),selection_digest:"d".repeat(64),scope:{kind:"global"},task_session_id:original.generate.task_session_id,receipts:[],host_request:original};
 const admission={schema_version:1,host_selection:selection,original_request:original,submitted_goal:goal,submitted_goal_digest:"e".repeat(64)};
 expect(agentPlanningAdmissionSchema.safeParse(admission).success).toBe(true);
 const {submitted_goal_digest:_,...noDigest}=admission;
 expect(agentPlanningAdmissionSchema.safeParse(noDigest).success).toBe(false);
 expect(agentPlanningAdmissionSchema.safeParse({...admission,original_request:{...original,generate:{...original.generate,expected_revision:4}}}).success).toBe(false);
});

test("generate keeps renderer trigger strict and requires original selection on the trusted Utility route", async () => {
 const contracts=await import("../src/index.js");
 const generate={schema_version:1,task_session_id:`task_session_${"a".repeat(26)}`,idempotency_key:`task_session_operation_${"b".repeat(26)}`,expected_revision:3};
 const original={kind:"task_session_generate",schema_version:1,workspace,generate};
 const selection={schema_version:1,owner_id:"original",plan_operation_id:generate.idempotency_key,original_request_digest:"c".repeat(64),selection_digest:"d".repeat(64),scope:{kind:"global"},task_session_id:generate.task_session_id,receipts:[],host_request:original};
 expect(contracts.taskSessionGenerateRequestSchema.parse(generate)).toEqual(generate);
 expect(contracts.taskSessionGenerateRequestSchema.safeParse({...generate,host_selection:selection}).success).toBe(false);
 expect(contracts.utilityCommandSchema.safeParse({type:"task-session.generate",request_id:"original_generate",schema_version:1,timestamp:"2026-09-30T00:00:00Z",request:generate}).success).toBe(false);
 expect(contracts.utilityCommandSchema.safeParse({type:"task-session.generate",request_id:"original_generate",schema_version:1,timestamp:"2026-09-30T00:00:00Z",request:{...generate,host_selection:selection}}).success).toBe(true);
});

test("existing Utility current can look up exact host-admitted originals without caller-supplied session authority", async () => {
 const contracts=await import("../src/index.js");
 const original={kind:"agent_plan",schema_version:1,plan_operation_id:"original_plan",workspace,request:goal};
 const selection={schema_version:1,owner_id:"original",plan_operation_id:"original_plan",original_request_digest:"c".repeat(64),selection_digest:"d".repeat(64),scope:{kind:"global"},receipts:[],host_request:original};
 const command={type:"agent.current",schema_version:1,timestamp:"2026-09-30T00:00:00Z",request_id:"current_original",request:{host_selections:[selection]}};
 expect(contracts.utilityCommandSchema.safeParse(command).success).toBe(true);
 expect(contracts.utilityCommandSchema.safeParse({...command,request:{host_selections:[selection],agent_session_id:`agt_${"a".repeat(32)}`}}).success).toBe(false);
 expect(contracts.ipcContract[contracts.agentIpcChannels.sessionCurrent].request.safeParse({planning:{workspace},host_selections:[selection]}).success).toBe(false);
});

test("existing project-file reference binds original planning action to workspace and operation rather than renderer scope alone", async () => {
 const contracts=await import("../src/index.js");
 const schema=contracts.ipcContract[contracts.ipcChannels.projectFileAgentReference].request;
 const source={node_id:`project_node_${"a".repeat(26)}`,scope:{kind:"global"}};
 expect(schema.safeParse(source).success).toBe(false);
 expect(schema.safeParse({...source,workspace,operation_id:"project_reference_original"}).success).toBe(true);
 expect(schema.safeParse({...source,workspace,operation_id:"project_reference_original",source_proof:"f".repeat(64)}).success).toBe(false);
});
