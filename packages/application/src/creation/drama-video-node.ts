export type DramaVideoNodeRole="base"|"fallback"|"lip-sync";
/** Preserve every original primary ID; backup IDs cannot collide with any primary shot. */
export function dramaVideoNodeId(shotId:string,role:DramaVideoNodeRole):string {
 return `${role==="base"?"video":role==="fallback"?"vf":"lip"}_${shotId}`;
}
