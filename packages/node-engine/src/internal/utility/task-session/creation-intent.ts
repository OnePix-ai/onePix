import {resolveActivatedCreationIntent} from "../../creation-intent-authority.js";
import type {DesktopCreationEntry} from "./creation-entry.js";
export {intentDigest,intentNotice} from "../../creation-intent-authority.js";
export function currentCreationIntent(entry:DesktopCreationEntry,id:string,continuationId?:string){
 return resolveActivatedCreationIntent({root:entry.dependencies.root,journal:entry.journal,initializations:entry.initializations,admissions:entry.admissions},id,continuationId);
}
