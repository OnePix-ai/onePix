import { provenEvaluationProfile } from "./evaluation-model-capability-fixture.js";
import { createProviderConfigSnapshot } from "@onepix/provider-adapters/snapshot";
import { type ProviderConfigSnapshot, type ProviderRegistryLease } from "@onepix/model-ports";
import { createAgentRuntimeFactory, type CreationModelLease } from "../../src/utility/agent/runtime-factory.js";
import type { CreationDecisionPort } from "@onepix/agent-contracts";
const selected = (model_id = "model-b") => ({ model_id, profile_id: `provider_profile_${"a".repeat(26)}`, provider_id: "openai-compatible" });
function snapshot(planning: string | null = "model-b", revision = 1): ProviderConfigSnapshot {
  const adapter = { id: "openai-compatible", version: "1.0.0" };
  return createProviderConfigSnapshot({ schema_version: 6, revision, defaults: {}, agent_defaults: planning ? { planning: selected(planning) } : {}, profiles: [provenEvaluationProfile({
    adapter, alias: "Evaluation", config: {}, credential_kind: "bearer", credential_ref: `credential_${"b".repeat(26)}`,
    display_name: "Evaluation", enabled: true, endpoint: { kind: "https", origin: "https://api.example", proxy: null },
    limits: { concurrency: 1, connect_timeout_ms: 5000, first_byte_timeout_ms: 30000, idle_timeout_ms: 30000, max_attempts: 1, retry_base_delay_ms: 250, retry_max_delay_ms: 250, total_timeout_ms: 60000 },
    models: ["model-b", "model-a"].map(model_id => ({ adapter, capabilities: ["text"], input_modalities: ["text"], output_modalities: ["text", "json"], model_id, provider_id: "openai-compatible", verified: true, version: "1.0.0", parameter_schema: {} })),
    profile_id: selected().profile_id, provider_id: selected().provider_id, result_origins: ["https://api.example"], template_id: "openai-compatible", template_version: 1,
  })] });
}
function providerFixture(planning: string | undefined = "model-b") {
  const state = { current: snapshot(planning ?? null), retains: 0, releases: 0, generates: 0, resolved: [] as unknown[], restored: [] as unknown[], resolveFailure: false, noText: false, wrongSnapshot: false, restoreFailure: false };
  const leases: ProviderRegistryLease[] = [];
  const unused = (): never => { throw Error("Unrelated provider capability"); };
  function lease(raw: ProviderConfigSnapshot): ProviderRegistryLease {
    const value = structuredClone(state.wrongSnapshot ? state.current : raw);
    const result: ProviderRegistryLease = {
      snapshot: value, snapshot_id: value.snapshot_id, defaults: value.defaults, workflow_catalog: [],
      catalog: value.profiles.flatMap(profile => profile.models.map(model => ({ alias: profile.alias, profile_id: profile.profile_id, model: state.noText ? { ...model, capabilities: ["image"] } : model }))),
      release: () => { state.releases++; }, retain: unused,
      resolveText: selection => { state.resolved.push(selection); if (state.resolveFailure) throw Error("Port unavailable"); return { generate: async () => { state.generates++; return { response_format: "text", response: "Controlled transport response", adapter: { id: "openai-compatible", version: "1.0.0" }, diagnostics: [] }; } }; },
      speechConfiguration: selection => value.profiles.some(profile=>profile.profile_id===selection.profile_id&&profile.provider_id===selection.provider_id&&profile.models.some(model=>model.model_id===selection.model_id&&model.capabilities.includes("speech")))?{voice_ids:["zh-CN-YunjianNeural"],custom_voice_id_allowed:false,speed:{min:0.5,max:2},reference_audio:false}:undefined,
      resolveTranscription: unused, resolveVision: unused, resolveImage: unused, videoInputRoles: unused, resolveVideo: unused, resolveSpeech: unused, resolveWorkflow: unused,
    };
    leases.push(result); return result;
  }
  const providerHost = {
    retainAgentCurrent: () => { state.retains++; return lease(state.current); },
    restore: async (value: ProviderConfigSnapshot, originalTask: string | undefined, scope: "agent-interactive") => {
      state.restored.push({ snapshot: structuredClone(value), task_id: originalTask, scope });
      if (state.restoreFailure) throw Error("Original snapshot unavailable"); return lease(value);
    },
  };
  const factory = createAgentRuntimeFactory({ executionMode: "development", providerHost });
  return { state, leases, providerHost, factory };
}

/** Actual retained/restored runtime identity; only decision transport is substituted. */
export function creationModelFixture(decisions:CreationDecisionPort,onRelease:()=>void=()=>{}) {
 const f=providerFixture();
 const wrap=(lease:CreationModelLease):CreationModelLease=>({...lease,decisions,release(){lease.release();onRelease();}});
 return {state:f.state,configureSpeech(){const {snapshot_id:_snapshot,...body}=f.state.current;f.state.current=createProviderConfigSnapshot({...body,profiles:body.profiles.map(profile=>({...profile,models:profile.models.map(model=>({...model,capabilities:[...new Set([...model.capabilities,"speech" as const])]}))}))});},changeModel(){f.state.current=snapshot("model-a",2);},runtime:{
  async beginCreation(...args:Parameters<typeof f.factory.beginCreation>){const lease=await f.factory.beginCreation(...args);return lease?wrap(lease):undefined;},
  selection: f.factory.selection,
  restoreSkillEvaluation: f.factory.restoreSkillEvaluation,
  async restoreCreation(...args:Parameters<typeof f.factory.restoreCreation>){return wrap(await f.factory.restoreCreation(...args));}
 }};
}
