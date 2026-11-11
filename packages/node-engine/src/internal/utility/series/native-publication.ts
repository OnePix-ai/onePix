import type {ArtifactStore} from "@onepix/application";
import type {TaskResourceStore,ProjectOutputIntentStore} from "@onepix/persistence";
import {isoDateTimeSchema} from "@onepix/domain";
import type {ResourceRef} from "@onepix/domain";
import {canonicalNativeManifestSha256} from "../../native-fs-guard/protocol.js";
import {productionDigest,productionBytesDigest} from "../short-drama/files.js";
type Options={task_id:string;artifacts:ArtifactStore;intents:Pick<ProjectOutputIntentStore,"load">};
/** Independent native commit and the original exact artifact manifest; reading never repairs authority. */
export async function readSeriesNativePublication(options:Options){const proof=await options.intents.load(options.task_id);if(!proof||proof.state!=="committed"||proof.task_id!==options.task_id)throw Error("series_native_publication_missing");const records=[...await options.artifacts.list(options.task_id)].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);if(proof.manifest_sha256!==canonicalNativeManifestSha256(records.map((r,index)=>({index,relative_path:r.path,sha256:r.sha256,byte_count:r.size})))||proof.artifact_count!==records.length||proof.total_bytes!==records.reduce((sum,row)=>sum+row.size,0))throw Error("series_native_publication_changed");return proof;}
export async function matchesSeriesNativePublication(options:Options,retained:unknown):Promise<boolean>{
 if(!retained||typeof retained!=="object"||Array.isArray(retained)||!("updated_at" in retained))return false;
 const {updated_at:observedAt,...retainedCommit}=retained;
 const timestamp=isoDateTimeSchema.safeParse(observedAt);
 if(!timestamp.success)return false;
 const {updated_at:currentAt,...currentCommit}=await readSeriesNativePublication(options);
 // A repeated native observation advances only updated_at. The trusted store
 // validates the current record's exact shape and every other field must match it.
 return Date.parse(timestamp.data)>=Date.parse(currentCommit.prepared_at)&&
  Date.parse(timestamp.data)<=Date.parse(currentAt)&&productionDigest(retainedCommit)===productionDigest(currentCommit);
}
export async function retainSeriesNativePublication(options:Options&{resources:TaskResourceStore;authorize():Promise<void>},signal:AbortSignal){await options.authorize();return options.resources.putJson(options.task_id,await readSeriesNativePublication(options),signal,()=>options.authorize());}
export async function verifySeriesNativePublication(options:Options&{resources:TaskResourceStore},reference:ResourceRef,signal:AbortSignal){
 if(reference.task_id!==options.task_id)throw Error("series_native_publication_owner");
 const data=await options.resources.resolve(reference,signal);
 if(data.mediaType!=="application/json"||productionBytesDigest(data.bytes)!==reference.digest||
  !await matchesSeriesNativePublication(options,JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(data.bytes))))throw Error("series_native_publication_changed");
}
