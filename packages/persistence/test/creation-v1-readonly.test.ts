import {expect,it} from "vitest";
import {readFile,mkdtemp,realpath} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {readHistoricalCreation} from "@onepix/domain";
import {FileCreationSessionStore} from "../src/index.js";
import {writeAgentRecord,readAgentRecord} from "../src/agent-record-file.js";
it("old document bytes are projected read-only after validation and never rewritten",async()=>{
 const bytes=await readFile(new URL("../../domain/test/fixtures/creation-v1-original.json",import.meta.url)),before=createHash("sha256").update(bytes).digest("hex"),projection=readHistoricalCreation(bytes);
 expect(projection.status).toBe("read-only");expect(projection.original_bytes).toEqual(new Uint8Array(bytes));expect(createHash("sha256").update(bytes).digest("hex")).toBe(before);
 expect(readHistoricalCreation(new TextEncoder().encode('{"schema_version":1,"id":"damaged"}')).status).toBe("unavailable");
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-v1-readonly-"))),id=`task_session_${"a".repeat(26)}`,raw={schema_version:1,revision:0,document:JSON.parse(bytes.toString()),session:{task_session_id:id,scope:"global",execution_policy:{mode:"direct"},current_stage:"brief",phase:"working",confirmations:[],resource_catalog_revision:0,created_at:"2026-10-20T00:00:00.000Z",updated_at:"2026-10-20T00:00:00.000Z"},undo_stack:[],redo_stack:[],receipts:[],operations:[]};
 await writeAgentRecord(root,"creation-sessions-v1",id,raw);
 const store=new FileCreationSessionStore(root);await expect(store.get(id)).rejects.toThrow("historical_creation_read_only");
 expect(await readAgentRecord(root,"creation-sessions-v1",id,value=>value as typeof raw,value=>value.session.task_session_id)).toEqual(raw);
});
