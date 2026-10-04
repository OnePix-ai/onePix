import {artifactRefSchema,resourceRefSchema} from "@onepix/domain";
import {createHash} from "node:crypto";
import {expect,it,vi} from "vitest";
import {copyContinuityResource,verifyContinuityResource} from "../../src/utility/composition/continuity-resource.js";
const bytes=new TextEncoder().encode("verified original continuity bytes"),digest=createHash("sha256").update(bytes).digest("hex"),task_id=`task_${"a".repeat(26)}`;
const artifact=artifactRefSchema.parse({schema_version:1 as const,id:`art_${"b".repeat(26)}`,task_id,kind:"image" as const,digest}),resource=resourceRefSchema.parse({schema_version:1 as const,id:`res_${"c".repeat(26)}`,task_id,digest}),signal=new AbortController().signal;
function fixture(){const resolve=vi.fn(async()=>({bytes,mediaType:"image/png",size:bytes.length})),admit=vi.fn(async()=>{}),putDerivedMedia=vi.fn(async(_task:unknown,_input:unknown,check:()=>Promise<void>)=>{await check();return resource;});return{store:{resolve,putDerivedMedia},admit};}
it("copies exact authenticated bytes through the task media importer and rechecks actual publication bytes",async()=>{
 const f=fixture();const ref=await copyContinuityResource(f.store as never,artifact,bytes,"png",f.admit,signal);
 expect(ref).toEqual(resource);expect(f.store.putDerivedMedia).toHaveBeenCalledWith(task_id,{bytes,mediaType:"image/png",displayName:`continuity-${artifact.id}.png`},f.admit,signal);expect(f.admit).toHaveBeenCalled();expect(f.store.resolve).toHaveBeenCalledWith(resource,signal);
});
it.each(["foreign-task","wrong-digest","changed-bytes","wrong-media"])("refuses %s generation resource",async mode=>{
 const f=fixture(),ref={...resource};if(mode==="foreign-task")ref.task_id=`task_${"d".repeat(26)}`;if(mode==="wrong-digest")ref.digest="d".repeat(64);
 if(mode==="changed-bytes")f.store.resolve.mockResolvedValueOnce({bytes:new Uint8Array([1]),mediaType:"image/png",size:1});if(mode==="wrong-media")f.store.resolve.mockResolvedValueOnce({bytes,mediaType:"audio/wav",size:bytes.length});
 await expect(verifyContinuityResource(f.store as never,artifact,ref,signal)).rejects.toThrow();expect(f.store.putDerivedMedia).not.toHaveBeenCalled();
});
it("refuses corrupted original bytes or absent importer before copy",async()=>{
 const f=fixture();await expect(copyContinuityResource(f.store as never,artifact,new Uint8Array([1]),"png",f.admit,signal)).rejects.toThrow();expect(f.store.putDerivedMedia).not.toHaveBeenCalled();
 await expect(copyContinuityResource({resolve:f.store.resolve} as never,artifact,bytes,"png",f.admit,signal)).rejects.toThrow();
});
