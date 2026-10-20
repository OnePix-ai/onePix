import {createHash} from "node:crypto";
import {readdir,readFile} from "node:fs/promises";
import {join} from "node:path";

/** Read-only evidence from an original UI-owned profile; never creates task state. */
export async function originalCreationRecords(profile:string){
 const root=join(profile,"home/.onepix/runtime-v1/data/agent");
 const records:Record<string,{sha256:string;record:unknown}>={};
 for(const directory of ["creation-initializations-v2","creation-model-pins-v1","creation-journals-v2"]){
  const names=(await readdir(join(root,directory))).filter(name=>name.endsWith(".json"));
  if(!names.length)throw Error(`Original ${directory} records are missing`);
  for(const name of names){
   const bytes=await readFile(join(root,directory,name));
   records[`${directory}/${name}`]={sha256:createHash("sha256").update(bytes).digest("hex"),record:JSON.parse(bytes.toString("utf8"))};
  }
 }
 return records;
}
