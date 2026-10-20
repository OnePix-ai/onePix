import {z} from "zod";
import {assetDefinitionSchema,assetPackageSchema,resourceRefSchema} from "@onepix/domain";
import {shortDramaPipelineInputSchema,productionPackageRecordSchema,canonicalCreationValue} from "@onepix/application";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import type {NativeAssetPreparationHost} from "../assets/preparation-services.js";
import type {NativeDramaScreenplayOptions} from "./screenplay-owner.js";
import {NativeProductionFiles} from "./files.js";
import {NativeProductionStageStore} from "./records.js";
export interface NativeDramaAssetOptions extends NativeDramaScreenplayOptions {assets:Pick<NativeAssetPreparationHost,"preflight"|"normalize"|"prepare"|"deliver"|"verify">;}
const manifestSchema=z.object({schema_version:z.literal(1),kind:z.literal("drama-assets"),delivery:resourceRefSchema,packages:z.array(resourceRefSchema).max(64)}).strict();
/** Both workflows invoke the same native view service, original admission and accounted model ports. */
export class NativeDramaAssetOwner {
 private readonly options:NativeDramaAssetOptions;
 constructor(options:NativeDramaAssetOptions){this.options=options;}
 async prepare(admission:CreationAdmissionV2,signal:AbortSignal){
  const options=this.options;if("kind"in admission.request||admission.request.pipeline_id!=="short-drama")throw Error("drama_assets_original_owner");const input=shortDramaPipelineInputSchema.parse(admission.request.input),owner=await options.authority.resolveProducerOwner(admission.operation_id,signal);if(canonicalCreationValue(owner.parent)!==canonicalCreationValue(admission))throw Error("drama_assets_original_owner");
  const files=new NativeProductionFiles({...options,task_id:admission.task_id,admit:async()=>{if(canonicalCreationValue(await options.originalAdmission(admission.task_id))!==canonicalCreationValue(admission))throw Error("drama_assets_original_owner");}}),stages=new NativeProductionStageStore({...options,admission}),original={...input.asset_preparation,work:input.work};
  await options.assets.preflight(admission.task_id,original,signal);const normalized=await options.assets.normalize(admission.task_id,original,signal),prepared=await options.assets.prepare(admission.task_id,original,normalized,signal),delivery=await options.assets.deliver(admission.task_id,original,prepared,signal);await options.assets.verify(admission.task_id,original,prepared,delivery,signal);
  const packages=[];for(const [index,reference]of delivery.packages.entries()){const pkg=assetPackageSchema.parse(await files.readJson(reference,signal)),definition=assetDefinitionSchema.parse(await files.readJson(pkg.definition,signal));if(canonicalCreationValue(pkg)!==canonicalCreationValue(prepared[index]))throw Error("drama_asset_package_changed");packages.push(productionPackageRecordSchema.parse({definition,package:pkg,reference}));}
  const manifest=manifestSchema.parse({schema_version:1,kind:"drama-assets",delivery:delivery.manifest,packages:delivery.packages}),reference=await files.putJson(manifest,signal);await stages.retain("assets",reference,signal);return{reference,packages};
 }
}
