import {templateBundleRefSchema} from "@onepix/domain";
import {creationAdmissionIdentity} from "@onepix/agent-contracts";
import {shortDramaPipelineInputSchema} from "@onepix/application";
import {productionAuthoringFixture} from "../../../../packages/application/test/production-authoring-fixture.js";
import {assetHostFixture} from "./asset-preparation-host-fixture.js";
import {creationFixture} from "../../../../packages/domain/test/creation-fixture.js";
import {productionDigest} from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import type {NativeAssetPreparationOptions} from "../../../../packages/node-engine/src/internal/utility/assets/preparation-services.js";
import {NativeDramaScreenplayOwner} from "../../../../packages/node-engine/src/internal/utility/short-drama/screenplay-owner.js";
export async function dramaProductionHostFixture(){const f=await assetHostFixture(),document=creationFixture(),input=shortDramaPipelineInputSchema.parse(productionAuthoringFixture());document.revision=0;document.resource_bindings=[];
 // Draft exact authored shot identities and copy the original asset invariant before admission hashing.
 if(document.shots.length!==input.shots.length)throw Error("Controlled native shot graph mismatch");
 document.shots.forEach((shot,index)=>{shot.id=input.shots[index]!.shot_id;shot.intent=input.shots[index]!.action;});
 document.timeline.clips.forEach((clip,index)=>{clip.shot_id=input.shots[index]!.shot_id;});
 document.continuity={schema_version:1,requirements:input.characters.map(character=>{
  const instance=input.instances.find(row=>row.instance_id===character.instance_id)!,asset=input.asset_preparation.plan.assets.find(row=>row.definition.asset_id===instance.asset_id)!,invariant=asset.definition.invariants.find(row=>row.locked);
  if(!invariant)throw Error("Controlled native asset invariant missing");
  return{id:`character_${character.role_id}`,kind:"character" as const,shot_ids:input.shots.filter(shot=>shot.visible_instance_ids.includes(character.instance_id)).map(shot=>shot.shot_id),invariants:invariant.value,visual_inputs:[],preparation:{pipeline:"short-drama" as const,subject_ids:[character.role_id]}};
 }).filter(requirement=>requirement.shot_ids.length>0),visual_pins:[],voice_pins:[]};
 input.template=templateBundleRefSchema.parse({id:"onepix.1080x1920.video-default",version:"1.0.0",digest:"8d1fceaeacc456fe69592d2e11341c95c02e455ca58eabc9049e1d4dd1a12bfc"});input.storyboard.route_id="reference-image";input.asset_preparation.image!.route_id="reference-image";input.video.route_id="first-frame-driving-audio";input.work={id:document.id,revision:0,digest:productionDigest(document)};f.f.admission.document=document;f.f.state.document=document;f.f.admission.request={schema_version:1,pipeline_id:"short-drama",pipeline_version:"1.0.0",input:JSON.parse(JSON.stringify(input))};f.f.admission.input_digest=productionDigest(f.f.admission.request);f.f.admission.identity_digest=productionDigest(creationAdmissionIdentity(f.f.admission));for(const asset of input.asset_preparation.plan.assets)for(const node of asset.nodes)if(node.angle!==asset.recipe.required_views[0])node.depends_on=[asset.nodes[0]!.id];f.f.admission.request.input=JSON.parse(JSON.stringify(input));f.f.admission.input_digest=productionDigest(f.f.admission.request);f.f.admission.identity_digest=productionDigest(creationAdmissionIdentity(f.f.admission));const options={...f.nativeOptions,authority:{resolveProducerOwner:async()=>({parent:f.f.admission})} as never};return{f:{...f,hostOptions:f.hostOptions as NativeAssetPreparationOptions},input,owner:new NativeDramaScreenplayOwner(options),options};}
