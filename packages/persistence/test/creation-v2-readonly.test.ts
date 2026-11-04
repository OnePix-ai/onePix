import {createHash} from "node:crypto";
import {link,lstat,mkdtemp,readFile,readdir,realpath,rm,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {afterEach,expect,it} from "vitest";
import {readHistoricalCreation,videoCreationDocumentSchema} from "@onepix/domain";
import {CreationSessionService} from "@onepix/application";
import {creationFixture} from "../../application/test/creation-fixture.js";
import {FileCreationSessionStore} from "../src/creation-session-store.js";
import {canonicalAgentJson,recordFileName,writeAgentRecord} from "../src/agent-record-file.js";
import {creationArchivedPhaseFixture} from "./creation-archived-phase-fixture.js";

const id=`task_session_${"a".repeat(26)}`,roots:string[]=[];
afterEach(async()=>{await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
const oldPerformance={schema_version:1,shot_id:"shot_1",layout:{id:"layout",revision:0,digest:"a".repeat(64)},visible_instance_ids:[],speaking_role_id:"A",utterance_ids:["line_1"],views:[],start_states:[],end_states:[],action:"Speak",gaze:"",axis_id:"axis"};
async function fixture(){
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-v2-archive-")));roots.push(root);
 const store=new FileCreationSessionStore(root),service=new CreationSessionService({store,clock:{now:()=>new Date("2026-11-05T00:00:00Z")}});
 const active=await service.create({task_session_id:id,scope:"global",document:creationFixture(),execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0});
 const raw={...active,document:{...active.document,shots:creationFixture().shots.map((shot,index)=>index===0?{...shot,performance:oldPerformance}:shot)}};
 await writeAgentRecord(root,"creation-sessions-v2",id,raw);
 const path=join(root,"creation-sessions-v2",recordFileName(id)),bytes=Buffer.from(`${JSON.stringify(JSON.parse(await readFile(path,"utf8")),null,2)}\n`);await writeFile(path,bytes);
 return{root,store,service,active,raw,path,bytes};
}

it("projects valid pre-upgrade V2 drama from its exact original bytes without making it executable",async()=>{
 const f=await fixture();
 const projection=readHistoricalCreation(f.bytes);
 expect(projection).toMatchObject({status:"read-only",resume_allowed:false,title:"Silent film",artifacts:[{id:"image_a",kind:"image"},{id:"image_b",kind:"image"},{id:"local_video",kind:"video"}]});
 expect(projection.original_bytes).toEqual(new Uint8Array(f.bytes));
 expect(videoCreationDocumentSchema.safeParse(f.raw.document).success).toBe(false);
});

it("reads retired V2 history and refuses active reads, resume, and replacement without touching original JSON or media",async()=>{
 const f=await fixture(),mediaPath=join(f.root,"original.mp4"),media=Buffer.from("original generated video");await writeFile(mediaPath,media);
 const files=await readdir(join(f.root,"creation-sessions-v2")),snapshots=await readdir(join(f.root,"creation-documents-v2"));
 for(let repeat=0;repeat<2;repeat++){
  const history=await f.store.getHistorical(id);
  expect(history).toMatchObject({status:"read-only",resume_allowed:false,title:"Silent film"});
  expect(history?.original_bytes).toEqual(new Uint8Array(f.bytes));
  await expect(f.store.get(id)).rejects.toThrow("historical_creation_read_only");
  await expect(f.service.get(id)).rejects.toThrow("historical_creation_read_only");
  await expect(f.store.save({...f.active,revision:1},0)).rejects.toThrow("historical_creation_read_only");
 }
 expect(await readdir(join(f.root,"creation-sessions-v2"))).toEqual(files);
 expect(await readdir(join(f.root,"creation-documents-v2"))).toEqual(snapshots);
 expect(await readFile(f.path)).toEqual(f.bytes);expect(await readFile(mediaPath)).toEqual(media);
});

it("keeps valid V2 performance sessions active",async()=>{
 const f=await fixture(),{speaking_role_id:_role,utterance_ids:_lines,...shared}=oldPerformance;
 const document=videoCreationDocumentSchema.parse({...f.active.document,shots:creationFixture().shots.map((shot,index)=>index===0?{...shot,performance:{...shared,schema_version:2,dialogue_cues:[],speaker_targets:[]},dialogue_captions:{schema_version:1,cues:[]}}:shot)});
 await writeAgentRecord(f.root,"creation-sessions-v2",id,{...f.active,document});
 await writeAgentRecord(f.root,"creation-documents-v2",`${id}:0`,{task_session_id:id,document});
 expect(await f.store.getHistorical(id)).toBeUndefined();expect((await f.store.get(id))?.document).toEqual(document);
 expect(await f.store.save({...f.active,document,revision:1},0)).toBe(true);
});

it.each(["performance","shot","artifact","state","extra"] as const)("does not disguise corrupt V2 %s as a retired task",async defect=>{
 const f=await fixture(),raw=structuredClone(f.raw);
 if(defect==="performance")raw.document.shots[0]!.performance={...oldPerformance,utterance_ids:["line_1","line_1"]};
 if(defect==="shot")raw.document.shots[1]!.id="shot_1";
 if(defect==="artifact")raw.document.artifacts[0]!.digest="b".repeat(64);
 if(defect==="state")raw.session.phase="awaiting_review";
 if(defect==="extra")Object.assign(raw.document.shots[0]!,{future_generation_mode:true});
 await writeAgentRecord(f.root,"creation-sessions-v2",id,raw);
 expect(await f.store.getHistorical(id)).toBeUndefined();
 await expect(f.store.get(id)).rejects.toThrow();
});

it.each(["digest","session"] as const)("rejects a V2 archive with changed %s authority without rewriting it",async defect=>{
 const f=await fixture(),envelope=JSON.parse(f.bytes.toString());
 if(defect==="digest")envelope.digest="f".repeat(64);
 else{envelope.record.session.task_session_id=`task_session_${"b".repeat(26)}`;envelope.digest=createHash("sha256").update(canonicalAgentJson(envelope.record)).digest("hex");}
 const bytes=Buffer.from(JSON.stringify(envelope));await writeFile(f.path,bytes);
 const before=await readdir(join(f.root,"creation-sessions-v2"));
 await expect(f.store.getHistorical(id)).rejects.toThrow();
 expect(await readFile(f.path)).toEqual(bytes);expect(await readdir(join(f.root,"creation-sessions-v2"))).toEqual(before);
});

it("leaves a stranded historical publication link untouched instead of repairing it on read",async()=>{
 const f=await fixture(),temporary=join(f.root,"creation-sessions-v2",`.${recordFileName(id)}.create-00.tmp`);await link(f.path,temporary);
 const before=await readdir(join(f.root,"creation-sessions-v2"));
 await expect(f.store.getHistorical(id)).rejects.toThrow();
 expect(await readdir(join(f.root,"creation-sessions-v2"))).toEqual(before);expect((await lstat(f.path)).nlink).toBe(2);
 expect(await readFile(f.path)).toEqual(f.bytes);expect(await readFile(temporary)).toEqual(f.bytes);
});

it("gives a valid active V2 state precedence over an older V1 history with the same session identity",async()=>{
 const f=await fixture(),oldDocument=JSON.parse(await readFile(new URL("../../domain/test/fixtures/creation-v1-original.json",import.meta.url),"utf8"));
 await writeAgentRecord(f.root,"creation-sessions-v1",id,{...f.active,schema_version:1,document:oldDocument});
 await writeAgentRecord(f.root,"creation-sessions-v2",id,f.active);
 expect(await f.store.getHistorical(id)).toBeUndefined();expect(await f.store.get(id)).toEqual(f.active);
});

it.each([false,true])("retires an actual sealed production phase without quarantining nested V1 evidence (nested-only=%s)",async nestedOnly=>{
 const f=await fixture();await writeAgentRecord(f.root,"creation-sessions-v2",id,f.active);
 const sealed=await creationArchivedPhaseFixture(f.store,f.service,id,"2026-11-05T00:00:00.000Z"),archived={...sealed.archived,...(nestedOnly?{document:sealed.active.document}:{})};
 expect(await f.store.getHistorical(id)).toBeUndefined();
 expect(await f.store.get(id)).toEqual(sealed.active);
 await writeAgentRecord(f.root,"creation-sessions-v2",id,archived);
 const original=await readFile(f.path),media=Buffer.from("original phase video"),mediaPath=join(f.root,"original-phase.mp4");await writeFile(mediaPath,media);
 const files=await readdir(join(f.root,"creation-sessions-v2"));
 const snapshots=await Promise.all((await readdir(join(f.root,"creation-documents-v2"))).map(async name=>({name,bytes:await readFile(join(f.root,"creation-documents-v2",name))})));
 expect(await f.store.getHistorical(id)).toMatchObject({status:"read-only",resume_allowed:false,title:"Silent film"});
 await expect(f.store.get(id)).rejects.toThrow("historical_creation_read_only");
 await expect(f.store.save({...sealed.active,revision:sealed.active.revision+1},sealed.active.revision)).rejects.toThrow("historical_creation_read_only");
 expect(await readdir(join(f.root,"creation-sessions-v2"))).toEqual(files);expect(await readFile(f.path)).toEqual(original);expect(await readFile(mediaPath)).toEqual(media);
 for(const snapshot of snapshots)expect(await readFile(join(f.root,"creation-documents-v2",snapshot.name))).toEqual(snapshot.bytes);
 const retained=JSON.parse(original.toString()).record;
 expect(retained.production_phase.production.document.shots[0].performance.schema_version).toBe(1);
 expect(retained.production_phase.production.effective.context.production_preparation.draft.shots[0].performance.schema_version).toBe(1);
 expect(retained.production_phase.checkpoint.context.production_preparation.draft.shots[0].performance.schema_version).toBe(1);
});

it.each(["performance","plan","effective","derivations"] as const)("does not archive corrupt sealed production %s",async defect=>{
 const f=await fixture();await writeAgentRecord(f.root,"creation-sessions-v2",id,f.active);
 const sealed=await creationArchivedPhaseFixture(f.store,f.service,id,"2026-11-05T00:00:00.000Z"),archived=structuredClone(sealed.archived),phase=archived.production_phase;
 if(defect==="performance")Object.assign(phase.production.document.shots[0]!.performance!,{utterance_ids:["line_1","line_1"]});
 if(defect==="plan")Object.assign(phase.production,{unknown_generation_mode:true});
 if(defect==="effective")phase.production.effective.shots[0]!.duration_frames++;
 if(defect==="derivations")phase.derivations=[{proof:{schema_version:1,operation_id:"bad_chain",feedback_event_id:"feedback",binding_digest:"a".repeat(64),from:{revision:0,digest:"a".repeat(64)},to:{revision:3,digest:"a".repeat(64)},owner:{id:"owner",digest:"a".repeat(64)}},review:{...phase.review,document_revision:3},publication_digest:"a".repeat(64),receipt_revision:archived.revision}];
 await writeAgentRecord(f.root,"creation-sessions-v2",id,archived);
 expect(await f.store.getHistorical(id)).toBeUndefined();await expect(f.store.get(id)).rejects.toThrow("record_quarantined");
});
