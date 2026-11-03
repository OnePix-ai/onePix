import {it,expect} from "vitest";
import {mkdtemp,mkdir,realpath,readFile,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {NativeRootAcquisitionUnavailable} from "@onepix/domain";
import {registerNativeGlobalWorkspace,readNativeWorkspaceRegistration} from "../src/native-workspace-registration.js";
import {recordFileName,writeAgentRecord} from "../src/agent-record-file.js";
import {NativeSourceClient} from "../../node-engine/src/internal/native-fs-guard/source-client.js";
import {testRecordLeaseResolver} from "../../../tests/support/configure-record-lease.js";

it.skipIf(process.platform!=="darwin").each([true,false])("renews a changed mount only with the same enrolled directory continuity: %s",async sameDirectory=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-global-continuity-"))),path=join(root,"global");await mkdir(path);
 const first=`nfi1:darwin:${"1".repeat(16)}:${"2".repeat(16)}:${"3".repeat(32)}`;
 const source=new NativeSourceClient(testRecordLeaseResolver),second=await source.root(path),fingerprint=await source.rootContinuity(path,second);
 let identity=first,digest=fingerprint;
 const acquire=async(expected?:string)=>{if(expected&&expected!==identity)throw new NativeRootAcquisitionUnavailable("identity-changed");return identity;};
 const continuity={fingerprint:async(expected:string)=>{await acquire(expected);return digest;}};
 await registerNativeGlobalWorkspace(root,path,acquire,continuity);
 const file=join(root,"workspace-root-registrations-v2",recordFileName("global")),before=await readFile(file);
 identity=second;if(!sameDirectory)digest="b".repeat(64);
 if(sameDirectory){
  expect(await registerNativeGlobalWorkspace(root,path,acquire,continuity)).toBe(second);
  expect(await readNativeWorkspaceRegistration(root)).toMatchObject({root_identity:second,root_fingerprint:fingerprint});
 }else{
  await expect(registerNativeGlobalWorkspace(root,path,acquire,continuity)).rejects.toThrow("workspace_registration_changed");
  expect(await readFile(file)).toEqual(before);
 }
 await source.dispose();
});

it.skipIf(process.platform!=="darwin")("native renewal preserves a corrupt original instead of laundering its registration",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-global-original-integrity-"))),path=join(root,"global");await mkdir(path);
 const source=new NativeSourceClient(testRecordLeaseResolver);
 try{
  await registerNativeGlobalWorkspace(root,path,expected=>source.root(path,expected),{fingerprint:expected=>source.rootContinuity(path,expected)});
  const previous=(await readNativeWorkspaceRegistration(root))!,file=join(root,"workspace-root-registrations-v2",recordFileName("global"));
  const envelope=JSON.parse(await readFile(file,"utf8"));envelope.digest="0".repeat(64);const corrupt=JSON.stringify(envelope)+"\n";await writeFile(file,corrupt);
  await expect(writeAgentRecord(root,"workspace-root-registrations-v2","global",previous)).rejects.toThrow("record_bytes_invalid");
  expect(await readFile(file,"utf8")).toBe(corrupt);
 }finally{await source.dispose();}
});

it.skipIf(process.platform!=="darwin").each(["root_path","root_identity","root_fingerprint"] as const)("native renewal refuses a forged %s even through a valid record lease",async field=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-global-renewal-denial-"))),path=join(root,"global");await mkdir(path);
 const source=new NativeSourceClient(testRecordLeaseResolver),identity=await source.root(path);
 try{
  await registerNativeGlobalWorkspace(root,path,expected=>source.root(path,expected),{fingerprint:expected=>source.rootContinuity(path,expected)});
  const previous=(await readNativeWorkspaceRegistration(root))!;
  const forged={...previous,[field]:field==="root_path"?`${path}/other`:field==="root_identity"?identity.replace(/.$/u,identity.endsWith("0")?"1":"0"):"0".repeat(64)};
  await expect(writeAgentRecord(root,"workspace-root-registrations-v2","global",forged)).rejects.toThrow("record_authority_invalid");
  expect(await readNativeWorkspaceRegistration(root)).toEqual(previous);
 }finally{await source.dispose();}
});
