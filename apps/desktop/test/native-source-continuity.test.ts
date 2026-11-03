import {expect,it} from "vitest";
import {mkdtemp,realpath,rename,mkdir,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {NativeSourceClient} from "../../../packages/node-engine/src/internal/native-fs-guard/source-client.js";
import {testRecordLeaseResolver} from "../../../tests/support/configure-record-lease.js";

it.skipIf(process.platform!=="darwin")("attests directory continuity through the verified native client and refuses a replacement",async()=>{
 const base=await realpath(await mkdtemp(join(tmpdir(),"onepix-root-continuity-client-"))),root=join(base,"workspace");await mkdir(root);
 const client=new NativeSourceClient(testRecordLeaseResolver);
 try{
  const identity=await client.root(root),before=await client.rootContinuity(root,identity);
  expect(before).toMatch(/^[a-f0-9]{64}$/u);
  await writeFile(join(root,"generated.mp4"),"retained media");
  expect(await client.rootContinuity(root,identity)).toBe(before);
  await rename(root,join(base,"original"));await mkdir(root);
  await expect(client.rootContinuity(root,identity)).rejects.toThrow("source_identity_changed");
 }finally{await client.dispose();await rm(base,{recursive:true,force:true});}
});
