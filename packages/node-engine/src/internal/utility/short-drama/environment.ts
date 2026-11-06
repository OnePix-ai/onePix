import {z} from "zod";
import {screenplaySchema,type ScreenplayV1} from "@onepix/domain";
import {canonicalCreationValue,shortDramaPipelineInputSchema,productionCapabilityPlanSchema} from "@onepix/application";
import {providerConfigSnapshotSchema,type ProviderRegistryLease} from "@onepix/model-ports";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import type {NativeDramaScreenplayOptions} from "./screenplay-owner.js";
import {NativeProductionStageStore} from "./records.js";
import {productionDigest} from "./files.js";
import {resolveNativeDramaCapabilities,sameNativeDramaRoutes} from "./capabilities.js";
const schema=z.object({schema_version:z.literal(2),kind:z.literal("drama-evidence-environment"),screenplay:screenplaySchema,screenplay_digest:z.string().regex(/^[a-f0-9]{64}$/u),snapshot:providerConfigSnapshotSchema,capabilities:productionCapabilityPlanSchema}).strict();
type Options=Pick<NativeDramaScreenplayOptions,"artifacts"|"originalAdmission">;
function verifyEnvironment(raw: unknown, admission: CreationAdmissionV2, screenplay: ScreenplayV1) {
  const value = schema.parse(raw);
  if (value.snapshot.snapshot_id !== admission.provider_snapshot?.id ||
      productionDigest(value.snapshot) !== admission.provider_snapshot.digest ||
      value.capabilities.provider_snapshot_digest !== admission.provider_snapshot.digest) throw Error("drama_environment_original_owner");
  if (productionDigest(screenplay) !== value.screenplay_digest ||
      productionDigest(value.screenplay) !== value.screenplay_digest) throw Error("drama_environment_screenplay_changed");
  return value;
}

export async function resolveDramaEnvironmentPlan(options: Options, admission: CreationAdmissionV2, lease: ProviderRegistryLease, screenplay: ScreenplayV1, signal: AbortSignal) {
  if ("kind" in admission.request || admission.request.pipeline_id !== "short-drama") throw Error("drama_environment_original_owner");
  const raw = await new NativeProductionStageStore({ ...options, admission }).read("environment", signal);
  const retained = raw === undefined ? undefined : verifyEnvironment(raw, admission, screenplay).capabilities;
  const current = resolveNativeDramaCapabilities(shortDramaPipelineInputSchema.parse(admission.request.input), lease, screenplay, retained);
  if (!retained) return current;
  if (!sameNativeDramaRoutes(retained, current)) throw Error("drama_environment_capabilities_changed");
  return retained;
}

export async function retainDramaEnvironment(options:Options,admission:CreationAdmissionV2,lease:ProviderRegistryLease,screenplay:ScreenplayV1,signal:AbortSignal){
 if("kind"in admission.request||admission.request.pipeline_id!=="short-drama"||admission.provider_snapshot?.id!==lease.snapshot_id||admission.provider_snapshot.digest!==productionDigest(lease.snapshot))throw Error("drama_environment_original_owner");
 const capabilities=await resolveDramaEnvironmentPlan(options,admission,lease,screenplay,signal);
 const value=schema.parse({schema_version:2,kind:"drama-evidence-environment",screenplay,screenplay_digest:productionDigest(screenplay),snapshot:lease.snapshot,capabilities});await new NativeProductionStageStore({...options,admission}).retain("environment",value,signal);
}
/** A semantic evidence reader, never a provider registry for generation. Every SDK resolution fails closed. */
export async function readDramaEnvironment(options:Options,admission:CreationAdmissionV2,screenplay:ScreenplayV1,signal:AbortSignal):Promise<ProviderRegistryLease>{
 if("kind"in admission.request||admission.request.pipeline_id!=="short-drama")throw Error("drama_environment_original_owner");const value=verifyEnvironment(await new NativeProductionStageStore({...options,admission}).read("environment",signal),admission,screenplay);
 const deny=():never=>{throw Error("drama_evidence_readonly");},lease:ProviderRegistryLease={catalog:[],workflow_catalog:[],snapshot:value.snapshot,snapshot_id:value.snapshot.snapshot_id,defaults:value.snapshot.defaults,productionCapabilities:(selection,capability)=>value.capabilities.nodes.find(row=>canonicalCreationValue(row.requirement.selection)===canonicalCreationValue(selection)&&row.descriptor.capability===capability)?.descriptor,resolveText:deny,resolveTranscription:deny,resolveVision:deny,resolveImage:deny,videoInputRoles:deny,resolveVideo:deny,resolveSpeech:deny,resolveWorkflow:deny,retain:deny,release:deny};
 if(productionDigest(resolveNativeDramaCapabilities(shortDramaPipelineInputSchema.parse(admission.request.input),lease,screenplay))!==productionDigest(value.capabilities))throw Error("drama_environment_capabilities_changed");return Object.freeze(lease);
}
