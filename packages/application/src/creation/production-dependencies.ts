import {productionSnapshotSchema,type ProductionSnapshotV2} from "@onepix/domain";
import {canonicalCreationValue} from "./canonical-value.js";
export interface ProductionImpactV1 {readonly schema_version:1;readonly changed_sources:readonly string[];readonly affected_nodes:readonly string[];readonly paid_media_nodes:readonly string[];}
/** Actual consumed projections, rather than entire mutable assets, determine invalidation. The after graph may describe proposed consumed inputs; it is never an executable seal and grants no repair budget. */
export function diffProductionDependencies(beforeRaw:ProductionSnapshotV2,afterRaw:ProductionSnapshotV2):ProductionImpactV1 {
 const before=productionSnapshotSchema.parse(beforeRaw),after=productionSnapshotSchema.parse(afterRaw),key=(row:ProductionSnapshotV2["dependencies"][number])=>canonicalCreationValue([row.consumer,row.source_kind,row.source_id,row.fields]),old=new Map(before.dependencies.map(row=>[key(row),row])),fresh=new Map(after.dependencies.map(row=>[key(row),row])),affected=new Set<string>(),changed=new Set<string>();
 for(const [id,row]of old)if(fresh.get(id)?.digest!==row.digest){affected.add(row.consumer);changed.add(`${row.source_kind}:${row.source_id}`);}
 for(const [id,row]of fresh)if(old.get(id)?.digest!==row.digest){affected.add(row.consumer);changed.add(`${row.source_kind}:${row.source_id}`);}
 const all=[...before.dependencies,...after.dependencies];let grew=true;while(grew){grew=false;for(const row of all)if(row.source_kind==="node"&&affected.has(row.source_id)&&!affected.has(row.consumer)){affected.add(row.consumer);grew=true;}}
 const paid=new Set(all.filter(row=>affected.has(row.consumer)&&row.consumer_kind!=="composition").map(row=>row.consumer));return{schema_version:1,changed_sources:[...changed].sort(),affected_nodes:[...affected].sort(),paid_media_nodes:[...paid].sort()};
}
