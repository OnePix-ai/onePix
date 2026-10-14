import {spawn} from "node:child_process";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
it("delivered entry validates offline before opening host configuration or credentials",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"onepix-cli-"));try{
 const request=join(dir,"request.json");await writeFile(request,JSON.stringify({schema_version:1}));
 const result=await new Promise<{code:number|null;output:string}>((resolve,reject)=>{
 const child=spawn(process.execPath,["--experimental-transform-types","--import","./scripts/register-typescript-relative-loader.mjs","scripts/onepix-agent.mjs","--host",join(dir,"absent.json"),"--credential-fd","3","validate","capabilities",request],{stdio:["ignore","pipe","pipe"]});let output="";child.stdout.on("data",data=>output+=String(data));child.stderr.resume();child.once("error",reject);child.once("close",code=>resolve({code,output}));});
 expect(result).toEqual({code:0,output:'{"schema_version":1,"status":"valid","command":"capabilities"}\n'});
 }finally{await rm(dir,{recursive:true,force:true});}
});
