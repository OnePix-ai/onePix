import { open } from "node:fs/promises";
import { runAgentCli } from "@onepix/agent-execution";

async function readText(path,maxBytes){
 const handle=await open(path,"r");
 try{const metadata=await handle.stat();if(!metadata.isFile()||metadata.size>maxBytes)throw Error("input_invalid");
 const bytes=await handle.readFile();if(bytes.byteLength>maxBytes)throw Error("input_invalid");return new TextDecoder("utf-8",{fatal:true}).decode(bytes);
 }finally{await handle.close();}
}
const controller=new AbortController();const interrupt=()=>controller.abort(Error("observation_interrupted"));
process.once("SIGINT",interrupt);process.once("SIGTERM",interrupt);
let host,credentials,output="",exitCode=2;
try{
 const args=process.argv.slice(2);let configPath,descriptor;
 while(args[0]?.startsWith("--")){
  const flag=args.shift(),value=args.shift();
  if(!value||value.length>4096||value.includes("\0"))throw Error("arguments_invalid");
  if(flag==="--host"&&configPath===undefined)configPath=value;
  else if(flag==="--credential-fd"&&descriptor===undefined&&/^[0-9]+$/.test(value)){descriptor=Number(value);if(!Number.isSafeInteger(descriptor)||descriptor<3||descriptor>1024)throw Error("arguments_invalid");}
  else throw Error("arguments_invalid");
 }
 exitCode=await runAgentCli(args,{readText,stdout:value=>{output+=value;},stderr:()=>{}},configPath?{
  async execute(request,signal){
   const {createStandaloneCreationHost,parseStandaloneInstallation,readCredentialDescriptor}=await import("@onepix/node-engine/standalone");
   const installation=parseStandaloneInstallation(await readText(configPath,65536));
   if(descriptor!==undefined)credentials=await readCredentialDescriptor(descriptor,{signal,timeoutMs:60000});
   host=await createStandaloneCreationHost(installation,{...(credentials?{credentials}:{})});
   return host.execute(request,signal);
  }
 }:undefined,controller.signal);
}catch{output=JSON.stringify({schema_version:1,status:"invalid",error:"INVALID_REQUEST"})+"\n";}
finally{
 try{await host?.close();}catch{exitCode=13;output=JSON.stringify({schema_version:1,status:"unknown",error:"HOST_DRAIN_INCOMPLETE"})+"\n";}
 credentials?.dispose();process.removeListener("SIGINT",interrupt);process.removeListener("SIGTERM",interrupt);
}
process.stdout.write(output);process.exitCode=exitCode;
