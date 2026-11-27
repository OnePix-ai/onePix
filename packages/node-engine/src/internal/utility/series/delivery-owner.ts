import {matchesSeriesNativePublication} from "./native-publication.js";
import {z} from "zod";
import {seriesRunJournalSchema,type SeriesRunNodeV1,type ResourceRef,type SeriesEpisodeAudioGap} from "@onepix/domain";
import {seriesChildIdentity,deriveSeriesDelivery,seriesEpisodeDeliverySchema,seriesDeliverySchema,canonicalCreationValue,type ArtifactStore,type SeriesDeliveryV1,productionByteDigest} from "@onepix/application";
import type {ProjectOutputIntentStore} from "@onepix/persistence";
import type {ProjectOutputPublisher} from "../project-output-publisher.js";
import {canonicalNativeManifestSha256} from "../../native-fs-guard/protocol.js";
import type {NativeProductionFiles} from "../short-drama/files.js";
import {productionDigest} from "../short-drama/files.js";
type Episode = z.infer<typeof seriesEpisodeDeliverySchema>;
type VerifiedChildOutput = NonNullable<Episode["output"]> & { audio_gaps?: SeriesEpisodeAudioGap[] };
interface Options {
 task_id:string;files:NativeProductionFiles;artifacts:ArtifactStore;
 authorize(signal:AbortSignal):Promise<void>;
 scope(signal:AbortSignal):Promise<{series_id:string;requested_episode_ids:string[]}>;
 publisher:Pick<ProjectOutputPublisher,"complete">;intents:Pick<ProjectOutputIntentStore,"load">;
 /** Must read and verify the original completed child admission, terminal output and native publication. */
 assessment?:{assess(delivery:SeriesDeliveryV1,signal:AbortSignal):Promise<ResourceRef>;verify(delivery:SeriesDeliveryV1,reference:ResourceRef,signal:AbortSignal):Promise<void>};
 children:{read(node:SeriesRunNodeV1,signal:AbortSignal):Promise<VerifiedChildOutput>;missingAudio?(episodeId:string):SeriesEpisodeAudioGap[]};
}
/** Native publication remains the filesystem owner. The root manifest never substitutes for child receipts. */
export class NativeSeriesDeliveryOwner {
 private readonly options:Options;
 constructor(options:Options){this.options=options;}
 private async nativeReceipt(signal:AbortSignal){
  const proof=await this.options.intents.load(this.options.task_id);if(!proof||proof.state!=="committed"||proof.task_id!==this.options.task_id)throw Error("series_root_publication_missing");
  const records=[...await this.options.artifacts.list(this.options.task_id)].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0),manifest=records.map((record,index)=>({index,relative_path:record.path,sha256:record.sha256,byte_count:record.size}));
  if(proof.manifest_sha256!==canonicalNativeManifestSha256(manifest)||proof.artifact_count!==records.length||proof.total_bytes!==records.reduce((sum,row)=>sum+row.size,0))throw Error("series_root_publication_changed");
  return this.options.files.putJson(proof,signal);
 }
 private async episode(journal:z.infer<typeof seriesRunJournalSchema>,episode_id:string,signal:AbortSignal):Promise<Episode>{
  const node=journal.nodes.find(row=>row.episode_id===episode_id);
  if(!node){
   if(!journal.nodes.some(row=>row.id==="shared_assets"&&["failed","blocked","cancelled"].includes(row.status)))throw Error("series_delivery_requested_node");
   const node_id=`episode_${productionDigest(episode_id).slice(0,40)}`,identity=await seriesChildIdentity(journal.root.identity_digest,node_id),audio_gaps=this.options.children.missingAudio?.(episode_id);
   return seriesEpisodeDeliverySchema.parse({episode_id,node_id,task_id:identity.task_id,status:journal.cancelled?"cancelled":"blocked",reason:"Required shared assets are unavailable; episode media was not submitted",...(audio_gaps?.length?{audio_gaps}:{})});
  }
  if(node.pipeline_id!=="short-drama")throw Error("series_delivery_requested_node");
  const status=node.status==="succeeded"||node.status==="failed"||node.status==="cancelled"||node.status==="blocked"?node.status:"unknown";
  const result=status==="succeeded"?await this.options.children.read(node,signal):undefined;
  const {audio_gaps,...output}=result??{};
  const gaps=result?audio_gaps:this.options.children.missingAudio?.(episode_id);
  return seriesEpisodeDeliverySchema.parse({episode_id,node_id:node.id,task_id:node.task_id,status,...(node.reason?{reason:node.reason}:{}),...(result?{output}:{}),...(gaps?.length?{audio_gaps:gaps}:{})});
 }
 async finalize(input:{series_id:string;requested_episode_ids:string[];journal:ResourceRef;shared_assets:ResourceRef[]},signal:AbortSignal):Promise<SeriesDeliveryV1>{
  await this.options.authorize(signal);const original=await this.options.scope(signal);if(productionDigest(original)!==productionDigest({series_id:input.series_id,requested_episode_ids:input.requested_episode_ids}))throw Error("series_delivery_original_scope");const journal=seriesRunJournalSchema.parse(await this.options.files.readJson(input.journal,signal));if(journal.series_id!==input.series_id||journal.root.task_id!==this.options.task_id)throw Error("series_delivery_original_journal");
  const episodes:Episode[]=[];
  for(const episode_id of input.requested_episode_ids)episodes.push(await this.episode(journal,episode_id,signal));
  const payload={schema_version:1,kind:"series-delivery-manifest",series_id:input.series_id,requested_episode_ids:input.requested_episode_ids,journal:input.journal,episodes,shared_assets:input.shared_assets,product_acceptance:"unassessed"},bytes=new TextEncoder().encode(`${canonicalCreationValue(payload)}\n`),path="series-manifest.v1.json",old=(await this.options.artifacts.list(this.options.task_id)).filter(row=>row.path===path);
  if(old.length){if(old.length!==1||old[0]!.sha256!==await productionByteDigest(bytes))throw Error("series_delivery_manifest_conflict");}else await this.options.artifacts.put({task_id:this.options.task_id,path,kind:"series-manifest",bytes,admit:()=>this.options.authorize(signal)});
  const manifest=await this.options.files.putJson(payload,signal);let root_publication:SeriesDeliveryV1["root_publication"];
  try{await this.options.publisher.complete(this.options.task_id,async()=>{signal.throwIfAborted();await this.options.authorize(signal);signal.throwIfAborted();});root_publication={status:"published",receipt:await this.nativeReceipt(signal)};}catch(error){signal.throwIfAborted();if(error instanceof Error&&error.message.startsWith("series_"))throw error;root_publication={status:"failed",reason:"Native project output publication did not complete"};}
  const value={schema_version:1 as const,task_id:this.options.task_id,series_id:input.series_id,requested_episode_ids:input.requested_episode_ids,journal:input.journal,episodes,shared_assets:input.shared_assets,manifest,root_publication,product_acceptance:"unassessed" as const},delivery=await deriveSeriesDelivery(value);return this.options.assessment?deriveSeriesDelivery({...value,assessment:await this.options.assessment.assess(delivery,signal)}):delivery;
 }
 async verify(raw:SeriesDeliveryV1,signal:AbortSignal){
  await this.options.authorize(signal);
  const value=seriesDeliverySchema.parse(raw),{digest,...body}=value,scope=await this.options.scope(signal);
  if(productionDigest(scope)!==productionDigest({series_id:value.series_id,requested_episode_ids:value.requested_episode_ids}))throw Error("series_delivery_original_scope");
  if(value.task_id!==this.options.task_id||digest!==productionDigest(body))throw Error("series_delivery_changed");
  const manifest=await this.options.files.readJson(value.manifest,signal) as {episodes?:unknown};
  if(productionDigest(manifest.episodes)!==productionDigest(value.episodes))throw Error("series_delivery_changed");
  const journal=seriesRunJournalSchema.parse(await this.options.files.readJson(value.journal,signal));
  if(journal.series_id!==value.series_id||journal.root.task_id!==this.options.task_id)throw Error("series_delivery_original_journal");
  for(const episode of value.episodes){
   const node=journal.nodes.find(row=>row.episode_id===episode.episode_id);
   let gaps=this.options.children.missingAudio?.(episode.episode_id)??[];
   if(!node){
    const expected=await this.episode(journal,episode.episode_id,signal);
    if(episode.node_id!==expected.node_id||episode.task_id!==expected.task_id||episode.output||episode.status!==expected.status)throw Error("series_delivery_changed");
   }else{
    if(node.id!==episode.node_id||node.task_id!==episode.task_id)throw Error("series_delivery_changed");
    if(episode.status==="succeeded"){
     const {audio_gaps,...output}=await this.options.children.read(node,signal);
     if(productionDigest(output)!==productionDigest(episode.output))throw Error("series_delivery_changed");
     gaps=audio_gaps??[];
    }
   }
   if(productionDigest(gaps)!==productionDigest(episode.audio_gaps??[]))throw Error("series_delivery_changed");
  }
  if(value.root_publication.status==="published"&&!await matchesSeriesNativePublication(this.options,await this.options.files.readJson(value.root_publication.receipt,signal)))throw Error("series_delivery_changed");
  if(this.options.assessment){
   if(!value.assessment)throw Error("series_delivery_assessment_missing");
   await this.options.assessment.verify(value,value.assessment,signal);
  }
  return value;
 }
}
