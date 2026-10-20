import {expect,it} from "vitest";
import {mkdir,writeFile,readFile,symlink} from "node:fs/promises";
import {join} from "node:path";
import {canonicalCreationValue} from "@onepix/application";
import {NativeAssetTransferSource,WorkspaceAssetTransferSink} from "../../../../packages/node-engine/src/internal/utility/assets/transfer-owner.js";
import {publishedAssetFixture} from "../../../../packages/persistence/test/asset-publication-fixture.js";
it("reads only an admitted portable directory and leaves original bytes unchanged",async()=>{
 const t=await publishedAssetFixture(),path=join(t.scopeRoot,"portable"),signal=new AbortController().signal;
 await mkdir(path);const transfer={schema_version:1,source_version:t.publication.version,manifest:t.fixture.manifest,evidence_claims:[]};
 const header=new TextEncoder().encode(`${canonicalCreationValue(transfer)}\n`);await writeFile(join(path,"asset-transfer.v1.json"),header);
 for(const entry of t.fixture.manifest.entries)await writeFile(join(path,entry.path),t.fixture.bytes[entry.id as keyof typeof t.fixture.bytes]);
 const owner=new NativeAssetTransferSource({source:t.native.nativeSource,admit:async id=>{if(id!=="admitted_snapshot")throw Error("snapshot_denied");return{root:t.scopeRoot,root_identity:t.native.globalRootIdentity,path:"portable",verify:async()=>undefined};}});
 const snapshot=await owner.open("admitted_snapshot",signal);
 expect(snapshot.observations).toHaveLength(t.fixture.manifest.entries.length);
 expect(await owner.read("admitted_snapshot",t.fixture.manifest.entries[0]!,signal)).toEqual(t.fixture.bytes.front);
 expect(await readFile(join(path,"asset-transfer.v1.json"))).toEqual(Buffer.from(header));
 await expect(owner.open("untrusted_path",signal)).rejects.toThrow("snapshot_denied");
 await symlink(join(path,"front.png"),join(path,"extra.png"));
 await expect(owner.open("admitted_snapshot",signal)).rejects.toThrow();
});

it("exports through original Workspace commands with an independent staging task and completion header last",async()=>{
 const t=await publishedAssetFixture(),signal=new AbortController().signal,task_id=`task_${"x".repeat(26)}`;
 await t.workspaces.create({schema_version:1,task_id,display_title:"Export",output_policy:"global",created_at:"2026-10-20T00:00:00.000Z",updated_at:"2026-10-20T00:00:00.000Z"});
 await t.tasks.saveMetadata(task_id,{task_id,status:"pending",created_at:"2026-10-20T00:00:00.000Z",input:{}});
 const resources=new (await import("@onepix/persistence")).TaskResourceStore(t.tasksRoot),outputs=new Map<string,Uint8Array>(),paths:string[]=[];
 const sink=new WorkspaceAssetTransferSink({resources,admit:async id=>{if(id!=="export_destination")throw Error("destination_denied");return{task_id,root_id:"workspace_root",path:"exports/cup",verify:async()=>undefined,execute:async command=>{paths.push(command.path);if(command.operation==="export")await resources.withStream(command.resource,async stream=>{const chunks=[];for await(const chunk of stream.chunks)chunks.push(chunk);outputs.set(command.path,Buffer.concat(chunks));},signal);}};}});
 const transfer={schema_version:1 as const,source_version:t.publication.version,manifest:t.fixture.manifest,evidence_claims:[]};
 await sink.write({schema_version:1,version:t.publication.version,destination_id:"export_destination"},transfer,async entry=>t.fixture.bytes[entry.id as keyof typeof t.fixture.bytes],signal);
 expect(paths.at(-1)).toBe("exports/cup/asset-transfer.v1.json");
 expect(outputs.get("exports/cup/front.png")).toEqual(Buffer.from(t.fixture.bytes.front));
 expect(JSON.parse(new TextDecoder().decode(outputs.get(paths.at(-1)!)!))).toEqual(transfer);
});
