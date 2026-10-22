import {mkdtemp,rm,readdir,readFile,writeFile,stat,symlink,unlink} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {afterEach,expect,it} from "vitest";
import {unwrapResource} from "@onepix/application";
import {createDesktopCreationResourceSources} from "../../node-engine/src/internal/utility/resources/sources.js";
const roots:string[]=[];afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
const access={actor:"agent",task_scope:{kind:"global"},allow_global:true} as const;
const policyKeys={knowledge:"1".repeat(64),style:"2".repeat(64),skill:"3".repeat(64)};
async function fixture(){const root=await mkdtemp(join(tmpdir(),"onepix-index-ready-"));roots.push(root);const options={root:join(root,"managed"),resourcesRoot:resolve("resources"),policyKeys,now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal};return{root,options};}
it("builtin index: reuse, rebuild and preserve source files",async()=>{
 const {root,options}=await fixture();let host=await createDesktopCreationResourceSources(options);
 const ref=(await host.inventory.headers()).find(item=>item.metadata.ref.id==="brief.outcome")!.metadata.ref;
 const content=unwrapResource(await host.knowledge.readRevision(access,ref))!;expect(content.body.subtype).toBe("document");
 const directory=join(options.root,`knowledge-index-${policyKeys.knowledge}`,"resource-knowledge-index-v1");
 const records=(await readdir(directory)).filter(name=>name.endsWith(".json"));const target=join(directory,records[0]!);const before=await stat(target);
 await createDesktopCreationResourceSources(options);expect((await stat(target)).mtimeMs).toBe(before.mtimeMs);
 const sentinel=join(root,"source.mp4");await writeFile(sentinel,"original source");await writeFile(target,"{broken");
 host=await createDesktopCreationResourceSources(options);
 const result=unwrapResource(await host.knowledge.search(access,ref,{query:"audience",limit:8}));expect(result.indexed).toBe(true);expect(result.items.length).toBeGreaterThan(0);expect(result.items[0]!.citation.resource_ref).toEqual(ref);
 expect((await readdir(directory)).some(name=>name.endsWith(".bad"))).toBe(true);expect(await readFile(sentinel,"utf8")).toBe("original source");
 expect(unwrapResource(await host.knowledge.readRevision(access,ref))).toEqual(content);
});
it("builtin index: symlinks are not repaired as corrupt content",async()=>{
 const {root,options}=await fixture();const host=await createDesktopCreationResourceSources(options);
 const directory=join(options.root,`knowledge-index-${policyKeys.knowledge}`,"resource-knowledge-index-v1");const name=(await readdir(directory)).find(name=>name.endsWith(".json"))!;
 const sentinel=join(root,"outside.txt");await writeFile(sentinel,"preserve");await unlink(join(directory,name));await symlink(sentinel,join(directory,name));
 const restarted=await createDesktopCreationResourceSources(options);const failed=(await restarted.inventory.headers()).filter(item=>item.state.status.validation.state==="failed");expect(failed.length).toBeGreaterThan(0);expect(await readFile(sentinel,"utf8")).toBe("preserve");expect((await readdir(directory)).some(name=>name.endsWith(".bad"))).toBe(false);
 expect((await host.inventory.headers()).length).toBeGreaterThan(0);
});
