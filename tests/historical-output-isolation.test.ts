import {it,expect} from "vitest";
import {mkdir,mkdtemp,writeFile,readFile,symlink,chmod} from "node:fs/promises";
import {join,resolve} from "node:path";
import {copyHistoricalProfile} from "./support/historical-profile.js";

it("requires explicit diagnostic opt-in and copies self-contained source only to independent fresh output",async()=>{
 const parent=resolve("test-results/playwright");await mkdir(parent,{recursive:true});const root=await mkdtemp(join(parent,"synthetic-copy-control-")),source=join(root,"source"),destination=join(root,"copy");await mkdir(source);await writeFile(join(source,"owner.json"),'original exact bytes');await chmod(join(source,"owner.json"),0o600);
 const previous=process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC;
 try{
  delete process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC;await expect(copyHistoricalProfile(source,destination)).rejects.toThrow("explicit opt-in");
  process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC="1";await expect(copyHistoricalProfile(source,source)).rejects.toThrow("independent");await expect(copyHistoricalProfile(source,join(source,"nested"))).rejects.toThrow("independent");
  await copyHistoricalProfile(source,destination);await writeFile(join(destination,"owner.json"),"diagnostic copy mutation");expect(await readFile(join(source,"owner.json"),"utf8")).toBe("original exact bytes");await expect(copyHistoricalProfile(source,destination)).rejects.toThrow("already exists");
  await symlink(join(source,"owner.json"),join(source,"linked.json"));await expect(copyHistoricalProfile(source,join(root,"linked-copy"))).rejects.toThrow("symlink refused");
 }finally{if(previous===undefined)delete process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC;else process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC=previous;}
});

it("refuses an output parent alias before any diagnostic copy touches that target",async()=>{
 const parent=resolve("test-results/playwright"),root=await mkdtemp(join(parent,"synthetic-parent-control-")),source=join(root,"source"),target=join(root,"retained-target"),alias=join(root,"alias");await mkdir(source);await mkdir(target);await writeFile(join(source,"source.json"),"source exact");await writeFile(join(target,"retained.json"),"retained exact");await symlink(target,alias,"dir");const previous=process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC;process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC="1";
 try{await expect(copyHistoricalProfile(source,join(alias,"copy"))).rejects.toThrow("actual owned output");expect(await readFile(join(target,"retained.json"),"utf8")).toBe("retained exact");await expect(readFile(join(target,"copy/source.json"))).rejects.toMatchObject({code:"ENOENT"});}finally{if(previous===undefined)delete process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC;else process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC=previous;}
});
