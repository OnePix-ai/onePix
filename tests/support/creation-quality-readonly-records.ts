import type {AgentRecordLeasePort} from "@onepix/persistence";
import {lstat} from "node:fs/promises";
import {join,resolve} from "node:path";
/** Fixture only: observe real lock lifetimes while denying retained-data mutations. */
export function readonlyRecordPort(port:AgentRecordLeasePort,root:string,observer:{record(value:unknown):void;trackPromise<T>(label:string,promise:Promise<T>):Promise<T>}):AgentRecordLeasePort {
 const denied=async():Promise<never>=>{throw Error("Readonly UI forbids record mutation");};
 return {acquire:async request=>{
  const owner=resolve(request.root),retained=resolve(root);
  if(owner!==retained&&!owner.startsWith(retained+"/"))throw Error("Readonly UI record owner outside retained input");
  const path=join(request.directory.realPath,"record-namespace.lock"),snapshot=async()=>{
   try{const value=await lstat(path);return {present:true,dev:value.dev,ino:value.ino,mode:value.mode,bytes:value.size};}
   catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return {present:false};throw error;}
  };
  observer.record({event:"readonly-lease-before",path,state:await snapshot()});
  const guard=await port.acquire(request);
  observer.record({event:"readonly-lease-acquired",path,state:await snapshot()});
  return {write:denied,delete:denied,quarantine:denied,close:async()=>{
   await observer.trackPromise(`readonly-record-close:${request.namespace}`,guard.close());
   observer.record({event:"readonly-lease-released",path,state:await snapshot()});
  }};
 }};
}
