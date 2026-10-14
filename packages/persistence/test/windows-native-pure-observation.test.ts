import {it,expect} from "vitest";
import {mkdtemp,realpath,readdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {FileWorkspaceOperationStore} from "../src/workspace-owner-store.js";
it("pure import receipt lookup does not create a namespace or native lease",async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-pure-import-")));
 expect(await new FileWorkspaceOperationStore(root).getImport("a".repeat(64))).toBeUndefined();
 expect(await readdir(root)).toEqual([]);
});
