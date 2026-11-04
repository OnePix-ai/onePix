import {expect,it} from "vitest";
import * as domain from "../src/index.js";
import {creationFixture} from "./creation-fixture.js";
const digest="a".repeat(64);
const state=(instance_id:string)=>({instance_id,position:{x:0,y:0,z:0},pose:"",held_instance_ids:[]});
const performance=()=>({schema_version:2,shot_id:"shot_1",layout:{id:"room",revision:0,digest},visible_instance_ids:["A","B"],dialogue_cues:[{utterance_id:"u1",delivery:"on_screen"},{utterance_id:"u2",delivery:"on_screen"},{utterance_id:"u3",delivery:"off_screen"}],speaker_targets:[{slot:"left",instance_id:"A"},{slot:"right",instance_id:"B"}],views:[],start_states:[state("A"),state("B")],end_states:[],action:"",gaze:"",axis_id:"axis"});
it("accepts V2 A/B/A cues and rejects obsolete authoring and duplicate targets",()=>{
 const p=performance();expect(domain.shotPerformanceSchema.safeParse(p).success).toBe(true);
 for(const mutate of [(p:ReturnType<typeof performance>)=>p.dialogue_cues.push(p.dialogue_cues[0]!), (p:ReturnType<typeof performance>)=>p.speaker_targets[1]!.slot="left",(p:ReturnType<typeof performance>)=>p.speaker_targets[1]!.instance_id="A",(p:ReturnType<typeof performance>)=>Object.assign(p,{utterance_ids:["u1"],speaking_role_id:"A"})]){const bad=performance();mutate(bad);expect(domain.shotPerformanceSchema.safeParse(bad).success).toBe(false);}
});
it("keeps explicitly named V1 archive decoders apart from active schemas",()=>{
 const {dialogue_cues:_c,speaker_targets:_t,...p}=performance(),old={...p,schema_version:1,utterance_ids:["u1"],speaking_role_id:"A"};
 expect(domain.shotPerformanceSchema.safeParse(old).success).toBe(false);
 expect(domain.shotPerformanceV1ArchiveSchema.safeParse(old).success).toBe(true);
});
const work=()=>{const doc=creationFixture();Object.assign(doc.shots[0]!,{performance:performance(),dialogue_captions:{schema_version:1,cues:["u1","u2","u3"].map((utterance_id,i)=>({utterance_id,text:"same text",start_frame:i*20,duration_frames:20,text_source:"screenplay",timing_source:"clock"}))}});return doc;};
it("requires ordered cue captions for V2, excluding ordinary caption authority while keeping recipe layout",()=>{
 expect(domain.videoCreationDocumentSchema.safeParse(work()).success).toBe(true);
 for(const mutate of [(s:ReturnType<typeof work>["shots"][number])=>delete s.dialogue_captions,(s:ReturnType<typeof work>["shots"][number])=>s.caption="old",(s:ReturnType<typeof work>["shots"][number])=>s.caption_timing={start_frame:0,duration_frames:5},(s:ReturnType<typeof work>["shots"][number])=>s.dialogue_captions!.cues.reverse(),(s:ReturnType<typeof work>["shots"][number])=>s.dialogue_captions!.cues[1]!.utterance_id="u1",(s:ReturnType<typeof work>["shots"][number])=>s.dialogue_captions!.cues[1]!.start_frame=1,(s:ReturnType<typeof work>["shots"][number])=>s.dialogue_captions!.cues[2]!.duration_frames=200]){const doc=work();mutate(doc.shots[0]!);expect(domain.videoCreationDocumentSchema.safeParse(doc).success).toBe(false);}
 const doc=work();Object.assign(doc.shots[0]!,{recipe:{schema_version:1,bundle:{id:"onepix.1080x1920.text",version:"1.0.0",digest},parameters:{},policy:"caption-recipe-v1",layout:{id:"layout",description:"",regions:{caption:{x:0,y:0,width:1,height:1}},layers:["caption"]},overrides:{},caption:"old"}});expect(domain.videoCreationDocumentSchema.safeParse(doc).success).toBe(false);
 delete doc.shots[0]!.recipe!.caption;expect(domain.videoCreationDocumentSchema.safeParse(doc).success).toBe(true);
});
it("requires an empty caption container for silent V2 and preserves ordinary caption timing",()=>{
 const doc=work(),shot=doc.shots[0]!;Object.assign(shot.performance!,{dialogue_cues:[],speaker_targets:[]});Object.assign(shot,{dialogue_captions:{schema_version:1,cues:[]}});expect(domain.videoCreationDocumentSchema.safeParse(doc).success).toBe(true);
 const plain=creationFixture();plain.shots[0]!.caption="ordinary";plain.shots[0]!.caption_timing={start_frame:2,duration_frames:10};expect(domain.videoCreationDocumentSchema.safeParse(plain).success).toBe(true);
 plain.shots[0]!.caption_timing.duration_frames=200;expect(domain.videoCreationDocumentSchema.safeParse(plain).success).toBe(false);
});
it("versions snapshots separately and preserves original V1 performances in archive decoding",()=>{
 const resource={schema_version:1,id:`res_${"r".repeat(26)}`,task_id:"task_fixture",digest};
 const p=performance(),snapshot={schema_version:2,id:"snapshot",revision:0,work:{id:"work",revision:0,digest},screenplay:resource,packages:[],instances:[],characters:[],layouts:[],performances:[p],dialogue:[],storyboards:[],references:[{shot_id:p.shot_id,projection:resource}],style:resource,style_digest:digest,capability_plan:resource,clock:resource,dependencies:[]};
 expect(domain.productionSnapshotSchema.safeParse(snapshot).success).toBe(true);
 const {dialogue_cues:_c,speaker_targets:_t,...body}=p,old={...snapshot,schema_version:1,performances:[{...body,schema_version:1,utterance_ids:["u1"],speaking_role_id:"A"}]};
 expect(domain.productionSnapshotV1ArchiveSchema.parse(old)).toEqual(old);expect(domain.productionSnapshotSchema.safeParse(old).success).toBe(false);expect(domain.productionSnapshotV1ArchiveSchema.safeParse(snapshot).success).toBe(false);
});
