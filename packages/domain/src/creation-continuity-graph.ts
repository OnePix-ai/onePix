import type {CreationDocumentV2} from "./creation.js";

/** The actual kernel graph, including generated shots, cannot bypass an empty draft. */
export function assertCreationContinuityGraph(document:CreationDocumentV2,shotIds:readonly string[]):void {
 if(document.work_kind!=="video")return;
 if(shotIds.length>1&&!document.continuity?.requirements)throw Error("creation_continuity_not_ready:declaration_required");
 const actual=new Set(shotIds);
 for(const requirement of document.continuity?.requirements??[]){
  if(requirement.shot_ids.some(id=>!actual.has(id)))throw Error("creation_continuity_not_ready:shot_missing");
 }
}
