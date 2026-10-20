import {assetPackageSchema,assetDefinitionSchema,assetPreparationDocumentSchema,type CreationDocumentV2,type AssetPackageV1} from "@onepix/domain";
import {assetPreparationPipelineInputSchema,canonicalCreationValue,assertCreationProposal,type ArtifactStore} from "@onepix/application";
import {assetPreparationPipelineOutputSchema} from "@onepix/pipelines";
import type {CreationAdmissionV2} from "@onepix/agent-contracts";
import type {TaskResourceStore} from "@onepix/persistence";
import type {StandardArtifactManifestRegistry} from "../standard/media-service.js";
import {NativeProductionFiles,productionDigest} from "../short-drama/files.js";
import {NativeAssetViewNodeStore} from "./preparation-owner.js";
interface Options {artifacts:ArtifactStore;resources:TaskResourceStore;manifest:StandardArtifactManifestRegistry;originalAdmission(taskId:string):Promise<CreationAdmissionV2|undefined>;verifyPublication?(admission:CreationAdmissionV2,pkg:AssetPackageV1,signal:AbortSignal):Promise<void>;}
/** Terminal adoption verifies original native nodes, exact package closure and bytes; it never generates media. */
export class NativeAssetDeliveryOwner {
 private readonly options:Options;
 constructor(options:Options){this.options=options;}
 async verify(admission:CreationAdmissionV2,raw:unknown,signal:AbortSignal):Promise<CreationDocumentV2>{
  signal.throwIfAborted();if("kind"in admission.request||admission.request.pipeline_id!=="asset-preparation"||admission.document.work_kind!=="asset_preparation"||canonicalCreationValue(await this.options.originalAdmission(admission.task_id))!==canonicalCreationValue(admission))throw Error("asset_delivery_original_owner");
  const input=assetPreparationPipelineInputSchema.parse(admission.request.input),output=assetPreparationPipelineOutputSchema.parse(raw),before=admission.document;
  if(output.task_id!==admission.task_id||input.work.id!==before.id||input.work.revision!==before.revision||input.work.digest!==productionDigest(before)||canonicalCreationValue(input.plan)!==canonicalCreationValue(before.preparation))throw Error("asset_delivery_original_work");
  const admit=async()=>{throw Error("asset_delivery_readonly");},files=new NativeProductionFiles({task_id:admission.task_id,artifacts:this.options.artifacts,resources:this.options.resources,manifest:this.options.manifest,admit}),nodes=new NativeAssetViewNodeStore({task_id:admission.task_id,artifacts:this.options.artifacts,admitRetention:admit}),packages:AssetPackageV1[]=[];
  for(const reference of output.packages){const pkg=assetPackageSchema.parse(await files.readJson(reference,signal)),expected=input.plan.assets.find(asset=>asset.definition.asset_id===pkg.asset_id);if(!expected||packages.some(row=>row.asset_id===pkg.asset_id))throw Error("asset_delivery_package_set");
   const definition=assetDefinitionSchema.parse(await files.readJson(pkg.definition,signal));if(canonicalCreationValue(definition)!==canonicalCreationValue(expected.definition)||canonicalCreationValue(pkg.view_set.recipe)!==canonicalCreationValue(expected.recipe)||pkg.task_id!==admission.task_id)throw Error("asset_delivery_definition");
   if(input.plan.publish){if(!pkg.publication||!this.options.verifyPublication)throw Error("asset_delivery_publication_authority");await this.options.verifyPublication(admission,pkg,signal);}else if(pkg.publication)throw Error("asset_delivery_unrequested_publication");
   for(const view of pkg.view_set.views){if(canonicalCreationValue(await nodes.readNode(view.id,signal))!==canonicalCreationValue(view))throw Error("asset_delivery_original_view");await files.readArtifact(view.media,signal);await files.readJson(view.origin.evidence,signal);}packages.push(pkg);
  }
  if(packages.length!==input.plan.assets.length||canonicalCreationValue(output.previews)!==canonicalCreationValue(packages.flatMap(pkg=>pkg.view_set.views.map(view=>view.media))))throw Error("asset_delivery_package_set");
  const expectedManifest={schema_version:1,kind:"asset-preparation-delivery",work:input.work,packages:output.packages,views:packages.flatMap(pkg=>pkg.view_set.views.map(view=>({asset_id:pkg.asset_id,view_id:view.id,angle:view.angle,media:view.media}))),visual_assessment:"not-assessed",human_assessment:"not-assessed"};if(canonicalCreationValue(await files.readJson(output.manifest,signal))!==canonicalCreationValue(expectedManifest))throw Error("asset_delivery_manifest_changed");
  const artifacts=[...before.artifacts];for(const pkg of packages)for(const view of pkg.view_set.views){const retained=artifacts.find(row=>row.id===view.id&&row.revision===view.revision);if(retained){if(retained.digest!==view.media.digest||canonicalCreationValue(retained.content)!==canonicalCreationValue(view.media))throw Error("asset_delivery_view_identity");}else artifacts.push({id:view.id,revision:view.revision,kind:"image",digest:view.media.digest,content:view.media,dependencies:[]});}
  const document=assetPreparationDocumentSchema.parse({...before,revision:before.revision+1,packages:output.packages,artifacts});assertCreationProposal(before,document);return document;
 }
}
