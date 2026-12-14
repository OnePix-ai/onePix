import {expect,it,vi} from "vitest";
import {assertProfileMatchesTemplate,createProfileFromTemplate,createProviderConfigSnapshot,modelCapabilityFingerprint,resolveModelCapability} from "@onepix/provider-adapters";
import type {ProviderConfigSnapshot,TextExecutionConfigV1,ModelCapabilityObservationV1,ProviderProfileId,ProviderSnapshotId,SafeProviderProfileV4} from "@onepix/model-ports";
import {mergeModelCapabilityEvidence,PersistentProviderSettingsService} from "../src/main/provider-settings-service.js";
import {ProviderConfigurationCoordinator} from "../src/main/provider-configuration-coordinator.js";
const id=`provider_profile_${"p".repeat(26)}` as ProviderProfileId;
class File {value?:Uint8Array;async readAtomic(){return this.value;}async writeAtomic(value:Uint8Array){this.value=new Uint8Array(value);}async writeNewAtomic(value:Uint8Array){if(this.value)return false;await this.writeAtomic(value);return true;}}
async function fixture(templateId="oneapi",mediaHint=false,contextWindowTokens?:number){
 const file=new File();let next=0;
 const service=await PersistentProviderSettingsService.create({file,credentials:{configured:async()=>true},createSnapshot:createProviderConfigSnapshot,nextPreparedSettingsId:()=>`prepared_${++next}`,nextProfileId:()=>id});
 const base=createProfileFromTemplate({alias:"Capability test",profile_id:id,template_id:templateId});
 const {catalog_status:_pending,...configuredModel}=base.models[0]!;
 const profile:SafeProviderProfileV4={...base,...(templateId==="azure-openai"?{endpoint:{kind:"https" as const,origin:"https://northwind.openai.azure.com",proxy:null}}:{}),enabled:true,credential_ref:`credential_${"c".repeat(26)}`,models:[{...configuredModel,...(contextWindowTokens===undefined?{}:{context_window_tokens:contextWindowTokens,reasoning_capability:{schema_version:1 as const,dialect:"thinking-budget" as const,json_mode:"supported" as const,minimum_budget_tokens:1024,maximum_budget_tokens:16000}}),model_id:"any-future-model",verified:templateId!=="openai-compatible",...(mediaHint?{capabilities:["image" as const],input_modalities:["text" as const,"image" as const],output_modalities:["image" as const]}:{})}]};
 const p=await service.prepareUpsert(profile);await service.commitPrepared(p.prepared_settings_id);
 const active={id:service.current().snapshot_id};const events:string[]=[];
 const utility={activeSnapshotId:()=>active.id,async prepareSnapshot(snapshot:ProviderConfigSnapshot){events.push("prepare");return{prepared_id:"registry",snapshot_id:snapshot.snapshot_id};},async activatePrepared(){events.push("activate");active.id=service.current().snapshot_id;return{snapshot_id:active.id};},async discardPrepared(){},async prepareWorkflowRefresh(){throw Error("unused");},async restartAndApply(snapshot:ProviderConfigSnapshot){active.id=snapshot.snapshot_id;return{snapshot_id:active.id};},probeModelCapabilities:vi.fn(),refreshModels:vi.fn()};
 const coordinator=new ProviderConfigurationCoordinator({settings:service,utility,initialSnapshotId:active.id});
 const observation=(state:"supported"|"unknown"="supported"):ModelCapabilityObservationV1=>({schema_version:1,feature:"json_object",state,source:"probe",execution_fingerprint:modelCapabilityFingerprint(service.current().profiles[0]!,service.current().profiles[0]!.models[0]!),observed_at:"2026-10-22T16:00:00.000Z",reason:state==="supported"?"verified-json-object":"timeout"});
 return {file,service,utility,coordinator,events,observation};
}
it("persists an exact native capability result through prepare and activate, then reopens it",async()=>{
 const h=await fixture(),before=h.service.current(),observation=h.observation();
 h.utility.probeModelCapabilities.mockResolvedValue({schema_version:1,profile_id:id,model_id:"any-future-model",snapshot_id:before.snapshot_id,observation});
 await h.coordinator.probeModelCapabilities(id,"any-future-model",new AbortController().signal);
 const after=h.service.current();expect(after.revision).toBe(before.revision+1);expect(h.events).toEqual(["prepare","activate"]);
 expect(resolveModelCapability(after.profiles[0]!,after.profiles[0]!.models[0]!,"json_object")).toBe("supported");
 const reopened=await PersistentProviderSettingsService.create({file:h.file,credentials:{configured:async()=>true},createSnapshot:createProviderConfigSnapshot,nextPreparedSettingsId:()=>"unused",nextProfileId:()=>id});
 expect(resolveModelCapability(reopened.current().profiles[0]!,reopened.current().profiles[0]!.models[0]!,"json_object")).toBe("supported");
 expect(before.profiles[0]!.models[0]!.capability_observations).toBeUndefined();
});
it("commits planning and image verification together and reuses both for the same binding", async () => {
  const h = await fixture(), before = h.service.current(), observation = h.observation();
  const vision_observation = { ...observation, feature: "vision", reason: "verified-image-input" } as const;
  h.utility.probeModelCapabilities.mockResolvedValue({ schema_version: 1, profile_id: id,
    model_id: "any-future-model", snapshot_id: before.snapshot_id, observation, vision_observation });
  const verify = () => h.coordinator.probeModelCapabilities(id, "any-future-model", new AbortController().signal, true, undefined, true);

  await expect(verify()).resolves.toMatchObject({ observation, vision_observation });
  const after = h.service.current(), profile = after.profiles[0]!, model = profile.models[0]!;
  expect(after.revision).toBe(before.revision + 1);
  expect(h.events).toEqual(["prepare", "activate"]);
  expect(resolveModelCapability(profile, model, "json_object")).toBe("supported");
  expect(resolveModelCapability(profile, model, "vision")).toBe("supported");
  await expect(verify()).resolves.toMatchObject({ observation, vision_observation, snapshot_id: after.snapshot_id });
  expect(h.utility.probeModelCapabilities).toHaveBeenCalledTimes(1);
});

it("withdraws only the rejected vision default and lets a manual decision override or restore the result", async () => {
  const h = await fixture();
  const model_id = "any-future-model";
  const check = async (supported: boolean) => {
    h.utility.probeModelCapabilities.mockResolvedValue({
      schema_version: 1, profile_id: id, model_id, snapshot_id: h.service.current().snapshot_id,
      observation: h.observation(),
      vision_observation: {...h.observation(), feature: "vision",
        state: supported ? "supported" : "unsupported", reason: supported ? "verified-image-input" : "unsupported-image-input"},
    });
    await h.coordinator.probeModelCapabilities(id, model_id, new AbortController().signal, false, undefined, true);
  };
  await check(true);
  for (const capability of ["text", "vision"] as const) {
    await h.coordinator.setDefault({capability, profile_id: id, model_id});
  }
  expect(h.service.current().defaults.vision?.model_id).toBe(model_id);
  await check(false);
  expect(h.service.current().defaults.vision).toBeUndefined();
  expect(h.service.current().defaults.text?.model_id).toBe(model_id);
  for (const vision_override of [true, null]) {
    const change = await h.service.prepareUpdate({profile_id: id, model_settings: [{model_id, vision_override}]});
    await h.service.commitPrepared(change.prepared_settings_id);
    expect(h.service.current().profiles[0]!.models[0]?.capabilities).toEqual(vision_override ? ["text","vision"] : ["text"]);
  }
});

it("keeps the successful vision result when the planning probe times out", async () => {
  const h = await fixture(), before = h.service.current(), observation = h.observation("unknown");
  const vision_observation = { ...h.observation(), feature: "vision", reason: "verified-image-input" } as const;
  h.utility.probeModelCapabilities.mockResolvedValue({ schema_version: 1, profile_id: id,
    model_id: "any-future-model", snapshot_id: before.snapshot_id, observation, vision_observation });

  await h.coordinator.probeModelCapabilities(id, "any-future-model", new AbortController().signal, false, undefined, true);
  const profile = h.service.current().profiles[0]!, model = profile.models[0]!;
  expect(resolveModelCapability(profile, model, "json_object")).toBe("unknown");
  expect(resolveModelCapability(profile, model, "vision")).toBe("supported");
});

it("does not rewrite reused planning proof if the companion image check is inconclusive", async () => {
  const h = await fixture(), observation = h.observation();
  const saved = await h.service.prepareModelCapability(id, "any-future-model", observation);
  await h.service.commitPrepared(saved.prepared_settings_id);
  const before = h.service.current();
  const coordinator = new ProviderConfigurationCoordinator({
    settings: h.service, utility: { ...h.utility, activeSnapshotId: () => before.snapshot_id }, initialSnapshotId: before.snapshot_id,
  });
  const vision_observation = { ...h.observation("unknown"), feature: "vision" } as const;
  h.utility.probeModelCapabilities.mockResolvedValue({ schema_version: 1, profile_id: id,
    model_id: "any-future-model", snapshot_id: before.snapshot_id, observation, vision_observation });
  const signal = new AbortController().signal;
  await expect(coordinator.probeModelCapabilities(id, "any-future-model", signal, true, undefined, true))
    .resolves.toMatchObject({ observation, vision_observation });
  expect(h.utility.probeModelCapabilities).toHaveBeenCalledWith(id, "any-future-model", signal, undefined, true, true);
  expect(h.service.current()).toBe(before);
  expect(h.events).toEqual([]);
});
it.each(["profile","model","snapshot","fingerprint"])("rejects a %s-mismatched observation without persisting or activating",async mismatch=>{
 const h=await fixture(),before=h.service.current(),observation=h.observation();
 const result={schema_version:1,profile_id:id,model_id:"any-future-model",snapshot_id:before.snapshot_id,observation};
 if(mismatch==="profile")result.profile_id=`provider_profile_${"x".repeat(26)}`;
 if(mismatch==="model")result.model_id="different-model";
 if(mismatch==="snapshot")result.snapshot_id=`provider_snapshot_${"a".repeat(64)}` as ProviderSnapshotId;
 if(mismatch==="fingerprint")result.observation={...observation,execution_fingerprint:"a".repeat(64)};
 h.utility.probeModelCapabilities.mockResolvedValue(result);
 await expect(h.coordinator.probeModelCapabilities(id,"any-future-model",new AbortController().signal)).rejects.toThrow();
 expect(h.service.current()).toBe(before);expect(h.events).toEqual([]);
});
it("does not replace supported evidence or write settings for a transient unknown result",async()=>{
 const h=await fixture();const prepared=await h.service.prepareModelCapability(id,"any-future-model",h.observation());await h.service.commitPrepared(prepared.prepared_settings_id);
 const before=h.service.current();const coordinator=new ProviderConfigurationCoordinator({settings:h.service,utility:{...h.utility,activeSnapshotId:()=>before.snapshot_id},initialSnapshotId:before.snapshot_id});
 h.utility.probeModelCapabilities.mockResolvedValue({schema_version:1,profile_id:id,model_id:"any-future-model",snapshot_id:before.snapshot_id,observation:h.observation("unknown")});
 const result=await coordinator.probeModelCapabilities(id,"any-future-model",new AbortController().signal);
 expect(result.observation.state).toBe("unknown");expect(h.service.current()).toBe(before);expect(h.events).toEqual([]);
});
it("rejects an already cancelled request before any native provider call",async()=>{
 const h=await fixture(),controller=new AbortController();controller.abort();
 await expect(h.coordinator.probeModelCapabilities(id,"any-future-model",controller.signal)).rejects.toThrow();
 expect(h.utility.probeModelCapabilities).not.toHaveBeenCalled();expect(h.events).toEqual([]);
});
it("keeps proof after alias/limit edits and refresh, but invalidates it for endpoint and credential changes",async()=>{
 const h=await fixture("azure-openai");
 const verified=await h.service.prepareModelCapability(id,"any-future-model",h.observation()); await h.service.commitPrepared(verified.prepared_settings_id);
 const retained=h.service.current();
 const edit=await h.service.prepareUpdate({profile_id:id,alias:"Renamed",limits:{concurrency:8}});await h.service.commitPrepared(edit.prepared_settings_id);
 let current=h.service.current().profiles[0]!;
 expect(resolveModelCapability(current,current.models[0]!,"json_object")).toBe("supported");
 const {capability_observations:_proof,...discovered}=current.models[0]!;
 const refreshedModels=[discovered,{...discovered,model_id:"new-model"}];
 expect(()=>assertProfileMatchesTemplate(mergeModelCapabilityEvidence(current,refreshedModels))).not.toThrow();
 const refresh=await h.service.prepareModelRefresh(id,refreshedModels);await h.service.commitPrepared(refresh.prepared_settings_id);
 current=h.service.current().profiles[0]!;
 expect(resolveModelCapability(current,current.models[0]!,"json_object")).toBe("supported");
 expect(resolveModelCapability(current,current.models[1]!,"json_object")).toBe("unknown");
 const endpoint=await h.service.prepareUpdate({profile_id:id,endpoint:{origin:"https://other.openai.azure.com"}});await h.service.commitPrepared(endpoint.prepared_settings_id);
 current=h.service.current().profiles[0]!;
 expect(resolveModelCapability(current,current.models[0]!,"json_object")).toBe("unknown");
 expect(current.models[0]!.capability_observations).toBeUndefined();
 expect(resolveModelCapability(retained.profiles[0]!,retained.profiles[0]!.models[0]!,"json_object")).toBe("supported");
 const newProof=await h.service.prepareModelCapability(id,"any-future-model",h.observation());await h.service.commitPrepared(newProof.prepared_settings_id);
 const credential=await h.service.prepareAttachCredential(id,`credential_${"d".repeat(26)}`);await h.service.commitPrepared(credential.prepared_settings_id);
 current=h.service.current().profiles[0]!;
 expect(resolveModelCapability(current,current.models[0]!,"json_object")).toBe("unknown");
});
it("retains a configured planning default while the exact model is pending verification",async()=>{
 const h=await fixture();
 const draft=await h.service.prepareSetAgentDefault({profile_id:id,model_id:"any-future-model"});await h.service.commitPrepared(draft.prepared_settings_id);
 expect(h.service.current().agent_defaults.planning?.model_id).toBe("any-future-model");
});

it("rejects cancellation after a probe response before any settings write",async()=>{
 const h=await fixture(),before=h.service.current(),controller=new AbortController();
 h.utility.probeModelCapabilities.mockImplementation(async()=>{
  controller.abort();
  return {schema_version:1,profile_id:id,model_id:"any-future-model",snapshot_id:before.snapshot_id,observation:h.observation()};
 });
 await expect(h.coordinator.probeModelCapabilities(id,"any-future-model",controller.signal)).rejects.toThrow();
 expect(h.service.current()).toBe(before);expect(h.events).toEqual([]);
});
it("refreshes through the coordinator without discarding bound proof or granting it to a new catalog ID",async()=>{
 const h=await fixture("azure-openai");
 const proven=await h.service.prepareModelCapability(id,"any-future-model",h.observation());await h.service.commitPrepared(proven.prepared_settings_id);
 const before=h.service.current(),{capability_observations:_proof,...model}=before.profiles[0]!.models[0]!;
 h.utility.refreshModels.mockResolvedValue({profile_id:id,stale:false,models:[model,{...model,model_id:"new-model"}]});
 const coordinator=new ProviderConfigurationCoordinator({settings:h.service,utility:{...h.utility,activeSnapshotId:()=>h.service.current().snapshot_id},initialSnapshotId:before.snapshot_id});
 await coordinator.refreshModels(id);
 const current=h.service.current().profiles[0]!;
 expect(resolveModelCapability(current,current.models[0]!,"json_object")).toBe("supported");
 expect(resolveModelCapability(current,current.models[1]!,"json_object")).toBe("unknown");
 expect(h.events).toEqual(["prepare","activate"]);
});

it.each(["persistence","activation"])("rolls back proof when cancellation arrives during %s",async phase=>{
 const h=await fixture(),before=h.service.current(),controller=new AbortController();
 h.utility.probeModelCapabilities.mockResolvedValue({schema_version:1,profile_id:id,model_id:"any-future-model",snapshot_id:before.snapshot_id,observation:h.observation()});
 if(phase==="persistence"){
  const write=h.file.writeAtomic.bind(h.file);
  h.file.writeAtomic=async value=>{await write(value);controller.abort();};
 }else{
  const activate=h.utility.activatePrepared.bind(h.utility);
  h.utility.activatePrepared=async()=>{const result=await activate();controller.abort();return result;};
 }
 await expect(h.coordinator.probeModelCapabilities(id,"any-future-model",controller.signal)).rejects.toThrow();
 expect(h.service.current().snapshot_id).toBe(before.snapshot_id);
 expect(h.coordinator.isReady(before.snapshot_id)).toBe(true);
 expect(h.service.current().profiles[0]!.models[0]!.capability_observations).toBeUndefined();
});
it("retains defaults for promoted text after a catalog with media-only hints refreshes",async()=>{
 const h=await fixture("aliyun-token-plan-personal",true),raw=h.service.current().profiles[0]!.models;
 const proof=await h.service.prepareModelCapability(id,"any-future-model",h.observation());await h.service.commitPrepared(proof.prepared_settings_id);
 const direct=await h.service.prepareSetDefault({capability:"text",profile_id:id,model_id:"any-future-model"});await h.service.commitPrepared(direct.prepared_settings_id);
 const planning=await h.service.prepareSetAgentDefault({profile_id:id,model_id:"any-future-model"});await h.service.commitPrepared(planning.prepared_settings_id);
 const before=h.service.current();
 h.utility.refreshModels.mockResolvedValue({profile_id:id,models:raw,stale:false});
 const coordinator=new ProviderConfigurationCoordinator({settings:h.service,utility:{...h.utility,activeSnapshotId:()=>h.service.current().snapshot_id},initialSnapshotId:before.snapshot_id});
 await coordinator.refreshModels(id);
 expect(h.service.current().defaults).toEqual(before.defaults);
 expect(h.service.current().agent_defaults).toEqual(before.agent_defaults);
 expect(resolveModelCapability(h.service.current().profiles[0]!,h.service.current().profiles[0]!.models[0]!,"json_object")).toBe("supported");
});

it("keeps a manually configured unverified text model selectable before and after proof invalidation",async()=>{
 const h=await fixture("openai-compatible");
 expect(h.service.current().profiles[0]!.models[0]!.verified).toBe(false);
 const chosen=await h.service.prepareSetAgentDefault({profile_id:id,model_id:"any-future-model"});await h.service.commitPrepared(chosen.prepared_settings_id);
 const proof=await h.service.prepareModelCapability(id,"any-future-model",h.observation());await h.service.commitPrepared(proof.prepared_settings_id);
 const current=h.service.current().profiles[0]!;
 expect(current.models[0]!.verified).toBe(false);
 expect(resolveModelCapability(current,current.models[0]!,"json_object")).toBe("supported");
 const changed=await h.service.prepareUpdate({profile_id:id,endpoint:{origin:"https://custom.example"}});await h.service.commitPrepared(changed.prepared_settings_id);
 expect(h.service.current().agent_defaults.planning?.model_id).toBe("any-future-model");
 expect(h.service.current().profiles[0]!.models[0]!.verified).toBe(false);
 expect(resolveModelCapability(h.service.current().profiles[0]!,h.service.current().profiles[0]!.models[0]!,"json_object")).toBe("unknown");
});

it("reuses exact conclusive proof for automatic checks while explicit diagnosis can rerun",async()=>{
 const h=await fixture(),before=h.service.current();
 h.utility.probeModelCapabilities.mockImplementation(async()=>({schema_version:1,profile_id:id,model_id:"any-future-model",snapshot_id:h.service.current().snapshot_id,observation:h.observation()}));
 const [first,second]=await Promise.all([h.coordinator.probeModelCapabilities(id,"any-future-model",new AbortController().signal,true),h.coordinator.probeModelCapabilities(id,"any-future-model",new AbortController().signal,true)]);
 expect(first.observation.state).toBe("supported");expect(second.observation.state).toBe("supported");
 expect(h.utility.probeModelCapabilities).toHaveBeenCalledOnce();
 expect(h.service.current().revision).toBe(before.revision+1);
 await h.coordinator.probeModelCapabilities(id,"any-future-model",new AbortController().signal);
 expect(h.utility.probeModelCapabilities).toHaveBeenCalledTimes(2);
});
it("automatically rechecks when the execution endpoint changes",async()=>{
 const h=await fixture("azure-openai");
 h.utility.probeModelCapabilities.mockImplementation(async()=>({schema_version:1,profile_id:id,model_id:"any-future-model",snapshot_id:h.service.current().snapshot_id,observation:h.observation()}));
 await h.coordinator.probeModelCapabilities(id,"any-future-model",new AbortController().signal,true);
 await h.coordinator.update({profile_id:id,endpoint:{origin:"https://changed.openai.azure.com"}});
 await h.coordinator.probeModelCapabilities(id,"any-future-model",new AbortController().signal,true);
 expect(h.utility.probeModelCapabilities).toHaveBeenCalledTimes(2);
 expect(resolveModelCapability(h.service.current().profiles[0]!,h.service.current().profiles[0]!.models[0]!,"json_object")).toBe("supported");
});

it("reuses negative proof without treating a transient result as unsupported",async()=>{
 const h=await fixture();
 const observation={...h.observation(),state:"unsupported" as const,reason:"unsupported-response-format" as const};
 const prepared=await h.service.prepareModelCapability(id,"any-future-model",observation);await h.service.commitPrepared(prepared.prepared_settings_id);
 const before=h.service.current();
 const coordinator=new ProviderConfigurationCoordinator({settings:h.service,utility:{...h.utility,activeSnapshotId:()=>before.snapshot_id},initialSnapshotId:before.snapshot_id});
 const result=await coordinator.probeModelCapabilities(id,"any-future-model",new AbortController().signal,true);
 expect(result.observation.state).toBe("unsupported");expect(h.utility.probeModelCapabilities).not.toHaveBeenCalled();expect(h.service.current()).toBe(before);
});

it("projects a safe verification identity that changes with execution config but not display or limits",async()=>{
 const h=await fixture("azure-openai");
 const {sanitizeProviderProfileForRenderer}=await import("../src/main/provider-profile-projection.js");
 const {providerTemplateById}=await import("@onepix/provider-adapters");
 const profile=h.service.current().profiles[0]!,template=providerTemplateById("azure-openai");
 const before=sanitizeProviderProfileForRenderer(profile,template).models[0]!;
 expect(before.planning_verification_key).toMatch(/^[a-f0-9]{64}$/u);
 const renamed=sanitizeProviderProfileForRenderer({...profile,alias:"Renamed",limits:{...profile.limits,concurrency:8}},template).models[0]!;
 expect(renamed.planning_verification_key).toBe(before.planning_verification_key);
 const moved=sanitizeProviderProfileForRenderer({...profile,endpoint:{kind:"https",origin:"https://changed.openai.azure.com",proxy:null}},template).models[0]!;
 expect(moved.planning_capability).toBe("unknown");
 expect(moved.planning_verification_key).not.toBe(before.planning_verification_key);
});

it("normalizes an explicit public probe configuration before Native dispatch and proof verification",async()=>{
 const h=await fixture("oneapi",false,8192),before=h.service.current();
 const raw:TextExecutionConfigV1={schema_version:1,protocol:"chat-completions",response_format:"json",reasoning:{schema_version:1,mode:"auto",effort:"high"},max_output_tokens:32768};
 const actual={...raw,max_output_tokens:2048};
 h.utility.probeModelCapabilities.mockImplementation(async(profileId:string,modelId:string,_signal:AbortSignal,executionConfig?:TextExecutionConfigV1)=>({schema_version:1,profile_id:profileId,model_id:modelId,snapshot_id:before.snapshot_id,observation:{...h.observation(),execution_config:executionConfig,execution_fingerprint:modelCapabilityFingerprint(before.profiles[0]!,before.profiles[0]!.models[0]!,executionConfig)}}));
 await expect(h.coordinator.probeModelCapabilities(id,"any-future-model",new AbortController().signal,false,raw)).resolves.toMatchObject({observation:{state:"supported",execution_config:actual}});
 expect(h.utility.probeModelCapabilities.mock.calls[0]?.[3]).toEqual(actual);
 const profile=h.service.current().profiles[0]!;
 expect(resolveModelCapability(profile,profile.models[0]!,"json_object",actual)).toBe("supported");
});
