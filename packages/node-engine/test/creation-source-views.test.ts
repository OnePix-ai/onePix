import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { canonicalCreationValue, type CreationStateV2 } from "@onepix/application";
import { creationJournalEventSchema, type CreationJournalEventV2 } from "@onepix/agent-contracts";
import { FileCreationSourceAdoptionStore, FileWorkspaceOwnerStore } from "@onepix/persistence";
import { creationSourceViews } from "../src/internal/utility/task-session/creation-source-views.js";

afterEach(() => { vi.restoreAllMocks(); });
const task_session_id = "task_session_" + "t".repeat(26);
const state = {session:{task_session_id},document:{id:"work",work_kind:"video",shots:[],audio_tracks:[],artifacts:[]}} as unknown as CreationStateV2;
const bytes = Buffer.from("image"), digest = createHash("sha256").update(bytes).digest("hex");
const owner = {original_sha256:"a".repeat(64),task_id:"task",scope:{kind:"global"}};
type Owner = Awaited<ReturnType<FileWorkspaceOwnerStore["get"]>>;
type Adoption = Awaited<ReturnType<FileCreationSourceAdoptionStore["get"]>>;

function sources() {
  const authority=vi.spyOn(FileWorkspaceOwnerStore.prototype,"get").mockResolvedValue(owner as Owner);
  const adoptions = new Map<string,Adoption>();
  const store=vi.spyOn(FileCreationSourceAdoptionStore.prototype,"get").mockImplementation(async id=>adoptions.get(id));
  const events:CreationJournalEventV2[]=[];
  function append(payload:object) {
    const sequence=events.length,event_id="e"+sequence;
    events.push(creationJournalEventSchema.parse({schema_version:2,task_session_id,sequence,event_id,
      timestamp:new Date(sequence*1000).toISOString(),document_revision:1,stage:"brief",payload:{continuation_id:"run",...payload}}));
    return event_id;
  }
  function add(path:string,tool="creation.source.adopt",valid=true) {
    const id="adoption_"+String(events.length).padStart(26,"0");
    const artifact={id:"art",task_id:"task",kind:"image",digest};
    const record={path,task_id:artifact.task_id,size:bytes.length,sha256:digest,kind:"image"};
    const receipt={id,artifact,record};
    const source={task_session_id,work_id:"work",task_id:artifact.task_id,byte_count:bytes.length,
      scope:owner.scope,original_owner_digest:owner.original_sha256,relative_path:path};
    adoptions.set(id,{id,source,receipt} as unknown as Adoption);
    const receipt_digest=valid?createHash("sha256").update(canonicalCreationValue(receipt)).digest("hex"):"0".repeat(64);
    const decision_event_id=append({type:"model.decision",request_event_id:"r",decision:{
      schema_version:2,type:"command",tool:{id:tool,version:"1.0.0"},input:{},assistant_message:"Check"}});
    const action_event_id=append({type:"action.intent",decision_event_id,operation_id:id});
    append({type:"action.observation",action_event_id,operation_id:id,status:"succeeded",output:{
      origin:{workspace_adoption:{id,receipt_digest}},source:{path}}});
  }
  const view=(artifacts:Parameters<typeof creationSourceViews>[3])=>creationSourceViews("unused",state,events,artifacts);
  return {authority,store,events,add,view};
}
it("[agent-perf] indexes the journal once and verifies each exact immutable snapshot once per projection",async()=>{
  const {add,view,events,store}=sources();
  for(let i=0;i<100;i++)add("unrelated.png","workspace.read");
  add("a.png");add("a.png");add("b.png");add("b.png","creation.source.adopt",false);
  const scan=vi.spyOn(events,"find");
  const get=vi.fn(async()=>bytes);
  const getVerified=vi.fn(async():Promise<Buffer|undefined>=>bytes);
  const first=await view({get,getVerified});
  expect(first.links.map(link=>link.status)).toEqual(["not-refreshed","not-refreshed","not-refreshed","snapshot-unavailable"]);
  expect(first.links.at(-1)).not.toHaveProperty("artifact");
  expect(scan).not.toHaveBeenCalled();
  expect(store).toHaveBeenCalledTimes(4);
  expect(getVerified).toHaveBeenCalledTimes(2);
  expect(get).not.toHaveBeenCalled();
  getVerified.mockResolvedValue(undefined);
  const next=await view({get,getVerified});
  expect(next.links.every(link=>link.status==="snapshot-unavailable")).toBe(true);
  expect(getVerified).toHaveBeenCalledTimes(4);
  expect(get).not.toHaveBeenCalled();
});
it("retains byte verification for a basic reader and rejects concurrent owner revocation",async()=>{
  const {add,view,authority}=sources();
  add("a.png");add("a.png");
  const get=vi.fn(async()=>Buffer.from("wrong"));
  expect((await view({get})).links.map(link=>link.snapshot_status)).toEqual(["unavailable","unavailable"]);
  expect(get).toHaveBeenCalledTimes(1);
  get.mockResolvedValue(bytes);
  authority.mockResolvedValue({...owner,source_read_revoked:true} as Owner);
  expect((await view({get})).links.map(link=>link.status)).toEqual(["permission-revoked","permission-revoked"]);
  authority.mockResolvedValueOnce(owner as Owner).mockResolvedValue({...owner,revoked:true} as Owner);
  await expect(view({get})).rejects.toThrow("source_view_authority_changed");
  const reads=get.mock.calls.length;
  expect(await view({get})).toEqual({links:[],truncated:false});
  expect(get).toHaveBeenCalledTimes(reads);
});
