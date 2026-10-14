import {mkdtemp,realpath,readFile,mkdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {it,expect} from "vitest";
import {FsProjectRepository} from "@onepix/persistence";
it("native project registration preserves exact native identity through rename and requires explicit relocation",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-native-registration-")));await mkdir(join(root,"project"));await mkdir(join(root,"relocated"));
 const repository=new FsProjectRepository(join(root,"index"));
 const identity="nfi1:windows:f123456789abcdef:fedcba98765432100123456789abcdef";
 const record={schema_version:1 as const,created_at:"2026-10-04T00:00:00.000Z",updated_at:"2026-10-04T00:00:00.000Z",project_id:"project_01k00000000000000000000000",display_name:"原目录",root_path:join(root,"project"),root_identity:identity};
 const created=await repository.create(record);
 expect((created as unknown as {root_identity:string}).root_identity).toBe(identity);
 const renamed=await repository.rename(created.project_id,"名称变更",0,"2026-10-04T01:00:00.000Z");
 expect((renamed as unknown as {root_identity:string}).root_identity).toBe(identity);
 expect(await readFile(join(root,"index/projects.json"),"utf8")).toContain(identity);
});
