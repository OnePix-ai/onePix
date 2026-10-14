import {cp,lstat,mkdir,readdir,readFile,writeFile,realpath} from "node:fs/promises";
import {createHash} from "node:crypto";
import {dirname,join,resolve} from "node:path";
/** Explicit diagnostic copy only; copied root/authority records are never fresh acceptance. */
export async function copyHistoricalProfile(source:string,destination:string):Promise<string>{
 if(process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC!=="1")throw Error("Historical diagnostic requires explicit opt-in");
 const from=resolve(source),to=resolve(destination);
 if(from===to||to.startsWith(from+"/")||!to.startsWith(resolve("test-results/playwright")+"/"))throw Error("Historical diagnostic requires independent owned output");
 const original=await lstat(from);if(!original.isDirectory()||original.isSymbolicLink())throw Error("Historical input must be an actual directory");
 await lstat(to).then(()=>{throw Error("Historical copy output already exists");},error=>{if(error.code!=="ENOENT")throw error;});
 const rows:Array<{path:string;bytes:number;mode:number;sha256:string}>=[];
 const inventory=async(root:string,prefix=""):Promise<void>=>{for(const entry of await readdir(join(root,prefix),{withFileTypes:true})){const name=join(prefix,entry.name),file=join(root,name),info=await lstat(file);if(info.isSymbolicLink())throw Error("Historical diagnostic symlink refused");if(info.isDirectory())await inventory(root,name);else if(info.isFile()){const bytes=await readFile(file);rows.push({path:name,bytes:bytes.length,mode:info.mode&0o777,sha256:createHash("sha256").update(bytes).digest("hex")});}}};
 await inventory(from);await mkdir(dirname(to),{recursive:true});
 if(await realpath(dirname(to))!==dirname(to))throw Error("Historical copy requires actual owned output");
 await cp(from,to,{recursive:true,errorOnExist:true,force:false});
 for(const row of rows){const bytes=await readFile(join(to,row.path)),info=await lstat(join(to,row.path));if(bytes.length!==row.bytes||(info.mode&0o777)!==row.mode||createHash("sha256").update(bytes).digest("hex")!==row.sha256)throw Error("Historical copy identity changed");}
 await writeFile(to+".copy.json",JSON.stringify({source:from,destination:to,scope:"Copied diagnostic state, not fresh authority or acceptance",rows},null,2),{flag:"wx"});return to;
}
