import {expect,it} from "vitest";
import {z} from "zod";
import {AgentStoreError,StorageFailure} from "@onepix/persistence";
import {creationRuntimeFailureDiagnostic} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-runtime-diagnostic.js";
const id=`task_session_${"a".repeat(26)}`;
const direct={task_id:`task_${"b".repeat(26)}`,phase:"binding" as const};
it("retains the finite native ownership busy guard during direct startup",()=>{
 expect(creationRuntimeFailureDiagnostic(Error("execution_busy"),id,"direct",undefined,undefined,{...direct,phase:"ownership"})).toMatchObject({kind:"guard",guard:"execution_busy",direct:{phase:"ownership"}});
});
it("retains only exact direct task IDs and finite phases",()=>{
 expect(creationRuntimeFailureDiagnostic(Error("creation_session_binding_conflict"),id,"direct",undefined,undefined,direct)).toEqual({schema_version:1,task_session_id:id,stage:"direct",direct,kind:"guard",guard:"creation_session_binding_conflict"});
 expect(creationRuntimeFailureDiagnostic(Error(),id,"direct",undefined,undefined,{...direct,task_id:"private-path"})).toBeUndefined();
 expect(creationRuntimeFailureDiagnostic(Error(),id,"direct",undefined,undefined,{...direct,phase:"private-phase"} as never)).toBeUndefined();
 expect(creationRuntimeFailureDiagnostic(Error(),id,"run",undefined,undefined,direct)).not.toHaveProperty("direct");
 expect(creationRuntimeFailureDiagnostic(Error(),id,"private-stage" as never)).toBeUndefined();
});
it("classifies actual storage failures without leaking arbitrary codes, causes, paths or getters",()=>{
 const classified=creationRuntimeFailureDiagnostic(new AgentStoreError("record_digest_invalid"),id,"direct",undefined,undefined,direct);
 expect(classified).toMatchObject({kind:"storage",storage:{category:"agent_record",reason:"record_digest_invalid"}});
 const arbitrary=creationRuntimeFailureDiagnostic(new AgentStoreError("Bearer private-code"),id,"direct",undefined,undefined,direct);
 expect(arbitrary).toMatchObject({kind:"storage",storage:{category:"agent_record"}});expect(arbitrary?.storage).not.toHaveProperty("reason");
 const cause=Object.assign(Error("private source path"),{code:"EACCES",path:"/private/source",details:"private prompt"});
 expect(creationRuntimeFailureDiagnostic(new StorageFailure(cause),id,"direct",undefined,undefined,direct)).toMatchObject({kind:"storage",storage:{category:"atomic_json",errno:"EACCES"}});
 let reads=0;const error=new StorageFailure();Object.defineProperty(error,"cause",{get(){reads++;throw Error("private cause getter");}});
 expect(creationRuntimeFailureDiagnostic(error,id,"direct",undefined,undefined,direct)).toMatchObject({kind:"storage",storage:{category:"atomic_json"}});expect(reads).toBe(0);
 const getterCause=Error();Object.defineProperty(getterCause,"code",{get(){reads++;throw Error("private errno getter");}});
 expect(creationRuntimeFailureDiagnostic(new StorageFailure(getterCause),id,"direct",undefined,undefined,direct)?.storage).not.toHaveProperty("errno");expect(reads).toBe(0);
 expect(creationRuntimeFailureDiagnostic(new StorageFailure({code:"EACCES"}),id,"direct",undefined,undefined,direct)?.storage).not.toHaveProperty("errno");
 const serialized=JSON.stringify([classified,arbitrary,creationRuntimeFailureDiagnostic(new StorageFailure({code:"private-code",message:"private prompt"}),id,"direct",undefined,undefined,direct)]);
 expect(serialized).not.toMatch(/Bearer|private|source|prompt|path|stack/);
});
it("records only finite known runtime guards and never an arbitrary error message or name",()=>{
 expect(creationRuntimeFailureDiagnostic(Error("creation_model_unavailable"),id,"model_lease")).toMatchObject({task_session_id:id,stage:"model_lease",kind:"guard",guard:"creation_model_unavailable"});
 const error=Object.assign(Error("Bearer synthetic-private-prompt"),{name:"private-model-name"});const record=creationRuntimeFailureDiagnostic(error,id,"run");
 expect(record).toMatchObject({kind:"unexpected",error_type:"Other"});expect(JSON.stringify(record)).not.toMatch(/synthetic|private|Bearer/);
});
it("keeps bounded schema-owned runtime validation paths without values, messages or arbitrary keys",()=>{
 const error=new z.ZodError([{code:"invalid_type",expected:"string",path:["provider_snapshot","profiles",0,"synthetic-secret-key"],message:"synthetic-secret-value"}]);
 const record=creationRuntimeFailureDiagnostic(error,id,"model_pin");expect(record).toMatchObject({kind:"validation",issues:[{code:"invalid_type",path:["provider_snapshot","profiles",0,"field"]}]});expect(JSON.stringify(record)).not.toContain("synthetic");
});
it.each([false,true])("observes an original runner failure without changing the outcome when the observer throws=%s",async throws=>{
 const {CreationRunner}=await import("@onepix/agent-execution");const original=Error("original runner failure");let observed:unknown;
 const runner=new CreationRunner({journal:{readHead:async()=>{throw original;}},recordFailure:(error:unknown)=>{observed=error;if(throws)throw Error("diagnostic unavailable");}} as unknown as ConstructorParameters<typeof CreationRunner>[0]);
 await expect(runner.run({task_session_id:id,continuation_id:"original",model_call_limit:1,tool_call_limit:1,signal:new AbortController().signal})).resolves.toEqual({status:"blocked",reason:original.message});expect(observed).toBe(original);
});
it("records the actual factory open failure stage without changing the rejected original",async()=>{
 const {DesktopCreationRunnerFactory}=await import("../../src/utility/task-session/creation-runner-factory.js");const original=Error("private owner failure");const records:unknown[]=[];
 const factory=new DesktopCreationRunnerFactory({entry:{dependencies:{metadata:{get:async()=>{throw original;}}}},recordFailure:(record:unknown)=>records.push(record)} as unknown as ConstructorParameters<typeof DesktopCreationRunnerFactory>[0]);
 await expect(factory.open({session:{task_session_id:id}} as Parameters<typeof factory.open>[0],new AbortController().signal,{continuation_id:"original",model_call_limit:1,tool_call_limit:1})).rejects.toBe(original);
 expect(records).toMatchObject([{task_session_id:id,stage:"ownership",kind:"unexpected",error_type:"Error"}]);expect(JSON.stringify(records)).not.toContain("private owner failure");
});
it("does not let an arbitrary runtime error getter escape classification",()=>{
 const error=Error();Object.defineProperty(error,"message",{get(){throw Error("private getter failure");}});expect(creationRuntimeFailureDiagnostic(error,id,"run")).toMatchObject({kind:"unexpected",error_type:"Other"});
});
it.each(["message","name"] as const)("does not evaluate an overridden error %s accessor or retain alternating private values",field=>{
 const error=Error();let reads=0;
 Object.defineProperty(error,field,{get(){return ++reads===1?(field==="message"?"creation_workspace_missing":"AbortError"):"Bearer private diagnostic";}});
 const record=creationRuntimeFailureDiagnostic(error,id,"direct",undefined,undefined,direct);
 expect(record).toMatchObject({kind:"unexpected",error_type:"Other"});expect(reads).toBe(0);
 expect(JSON.stringify(record)).not.toMatch(/Bearer|private diagnostic/);
});
it("does not classify or read error getters when the factory has no diagnostic observer",async()=>{
 const {DesktopCreationRunnerFactory}=await import("../../src/utility/task-session/creation-runner-factory.js");let reads=0;const error=Error();Object.defineProperty(error,"message",{get(){reads++;throw Error("private getter failure");}});
 const factory=new DesktopCreationRunnerFactory({entry:{dependencies:{metadata:{get:async()=>{throw error;}}}}} as unknown as ConstructorParameters<typeof DesktopCreationRunnerFactory>[0]);
 await expect(factory.open({session:{task_session_id:id}} as Parameters<typeof factory.open>[0],new AbortController().signal,{continuation_id:"original",model_call_limit:1,tool_call_limit:1})).rejects.toBe(error);expect(reads).toBe(0);
});
it("reports only finite summary output termination categories without raw provider data",async()=>{
 const {ProviderOperationError}=await import("@onepix/model-ports");
 for(const [detail,category]of [["provider_output_incomplete","output_limit"],["provider_output_rejected","output_rejected"],["provider_json_content_invalid","invalid_json"],["Bearer synthetic-private-prompt","invalid_output"]]as const){
  const error=new ProviderOperationError({adapter:{id:"provider",version:"1.0.0"},code:"OUTPUT_INVALID",phase:"decode",provider_id:"fixture",correlation_id:`correlation_${"a".repeat(26)}`,retryable:false,detail});
  const record=creationRuntimeFailureDiagnostic(error,id,"compaction");expect(record).toMatchObject({stage:"compaction",kind:"provider",code:"OUTPUT_INVALID",category});expect(JSON.stringify(record)).not.toMatch(/Bearer|synthetic|private-prompt/);
 }
});

it.each([
 ["provider_endpoint_rejected", "provider_endpoint_rejected"],
 ["provider_target_dns_rejected", "provider_target_dns_rejected"],
 ["provider_proxy_dns_rejected", "provider_proxy_dns_rejected"],
 ["provider_credential_unavailable", "provider_credential_unavailable"],
 ["Bearer synthetic-private-route", undefined],
])("projects a finite creation provider configuration reason for %s", async (detail, expected) => {
 const {ProviderOperationError}=await import("@onepix/model-ports");
 const error=new ProviderOperationError({adapter:{id:"openai-image",version:"1.0.0"},code:"CONFIG_INVALID",phase:"configure",provider_id:"openai-image",correlation_id:`correlation_${"a".repeat(26)}`,retryable:false,detail});
 const record=creationRuntimeFailureDiagnostic(error,id,"direct",undefined,undefined,direct);
 expect(record).toMatchObject({kind:"provider",code:"CONFIG_INVALID",phase:"configure"});
 if(expected)expect(record).toHaveProperty("configuration_issue",expected);
 else expect(record).not.toHaveProperty("configuration_issue");
 expect(JSON.stringify(record)).not.toMatch(/Bearer|synthetic-private-route/);
});

it.each([
 {caller_aborted:false,dispatch_aborted:false,source:"adapter_or_internal"},
 {caller_aborted:false,dispatch_aborted:true,source:"dispatch_timer"},
 {caller_aborted:true,dispatch_aborted:true,source:"caller"},
])("records finite model abort provenance: $source",facts=>{
 const record=creationRuntimeFailureDiagnostic(new DOMException("Bearer synthetic-private-reason","AbortError"),id,"model",facts);
 expect(record).toMatchObject({kind:"unexpected",error_type:"AbortError",signals:facts});
 expect(JSON.stringify(record)).not.toMatch(/Bearer|synthetic|private-reason/);
 expect(creationRuntimeFailureDiagnostic(Error("private"),id,"run",facts)).not.toHaveProperty("signals");
});

it.each(["owner_verification","budget_reservation","adapter"] as const)("limits model substage diagnostics to finite host facts: %s",model_stage=>{
 const record=creationRuntimeFailureDiagnostic(new DOMException("Bearer private native reason","AbortError"),id,"model",{caller_aborted:false,dispatch_aborted:false},{model_stage,native_admission_aborted:true});
 expect(record).toMatchObject({model_stage,native_admission_aborted:true,signals:{source:"adapter_or_internal"}});
 expect(JSON.stringify(record)).not.toMatch(/Bearer|private native reason/);
});

it("keeps only bounded native lease evidence and drops arbitrary diagnostic fields",()=>{
 const loss={reason:"keepalive",heartbeat_gap_ms:2050,next_input_sequence:44,next_output_sequence:44,received_type:"failed",received_sequence:44,native_code:"TIMEOUT",private:"Bearer synthetic-secret"};
 const facts={model_stage:"budget_reservation" as const,native_lease:loss};
 const record=creationRuntimeFailureDiagnostic(Error("private"),id,"model",undefined,facts as never);
 expect(record).toMatchObject({native_lease:{reason:"keepalive",heartbeat_gap_ms:2050,next_input_sequence:44,next_output_sequence:44,received_type:"failed",received_sequence:44,native_code:"TIMEOUT"}});
 expect(JSON.stringify(record)).not.toMatch(/private|Bearer|synthetic/);
 const invalid=creationRuntimeFailureDiagnostic(Error(),id,"model",undefined,{...facts,native_lease:{...loss,native_code:"private"}} as never);
 expect(invalid).not.toHaveProperty("native_lease");
});

it("retains a native owner loss during command registration before any model request",async()=>{
 const {NativeFsGuardClientError}=await import("../../../../packages/node-engine/src/internal/native-fs-guard/client.js");
 const loss={reason:"keepalive" as const,heartbeat_gap_ms:2100,next_input_sequence:9,next_output_sequence:8,keepalive_started_gap_ms:2100,keepalive_phase:"send" as const,transport_code:"EPIPE" as const};
 expect(creationRuntimeFailureDiagnostic(new NativeFsGuardClientError("NATIVE_FS_GUARD_EXECUTION_LOST",loss),id,"commands")).toMatchObject({stage:"commands",native_client_code:"NATIVE_FS_GUARD_EXECUTION_LOST",native_lease:loss});
});
