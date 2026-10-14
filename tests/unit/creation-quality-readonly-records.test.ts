import {it,expect,vi} from "vitest";
import {mkdir,mkdtemp,writeFile,open,stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {readonlyRecordPort} from "../support/creation-quality-readonly-records.js";
it("observes the original lease while refusing every retained-record mutation before its native call",async()=>{
 const root=await mkdtemp(join(tmpdir(),"quality-ui-readonly-")),directory=join(root,"creation-sessions-v1");await mkdir(directory);await writeFile(join(directory,"record-namespace.lock"),"");
 const write=vi.fn(async()=>({identity:"original"})),remove=vi.fn(async()=>true),quarantine=vi.fn(async()=>true),close=vi.fn(async()=>{}),record=vi.fn();
 const original={acquire:vi.fn(async()=>({write,delete:remove,quarantine,close}))};
 const port=readonlyRecordPort(original,root,{record,trackPromise:(_label,promise)=>promise});
 const originalHandle=await open(directory),info=await stat(directory);
 const guard=await port.acquire({originalHandle,root,namespace:"creation-sessions-v1",directory:{dev:info.dev,ino:info.ino,realPath:directory}});
 await expect(guard.write({name:"test.json",bytes:new Uint8Array(),createOnly:false})).rejects.toThrow("Readonly UI forbids record mutation");
 await expect(guard.delete({name:"test.json"})).rejects.toThrow("Readonly UI forbids record mutation");
 await expect(guard.quarantine("test.json")).rejects.toThrow("Readonly UI forbids record mutation");
 expect(write).not.toHaveBeenCalled();expect(remove).not.toHaveBeenCalled();expect(quarantine).not.toHaveBeenCalled();await guard.close();await originalHandle.close();expect(close).toHaveBeenCalledTimes(1);
 expect(record.mock.calls.map(row=>row[0].event)).toEqual(["readonly-lease-before","readonly-lease-acquired","readonly-lease-released"]);
});
