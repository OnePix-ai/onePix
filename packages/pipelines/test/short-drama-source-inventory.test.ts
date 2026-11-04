import {expect,it} from "vitest";
import {shortDramaSourceInventoryItemSchema} from "../src/short-drama/composition-sources.js";
const row={artifact:{schema_version:1,task_id:"task_drama",id:`art_${"a".repeat(26)}`,digest:"a".repeat(64),kind:"audio"},frame_index:0,operation:"speech",path:"media/dialogue.wav",size_bytes:100,generation_receipt:{schema_version:1,task_id:"task_drama",id:`res_${"a".repeat(26)}`,digest:"b".repeat(64)}};
it("retains distinct utterance identities when two canonical lines share bytes",()=>{
 const a=shortDramaSourceInventoryItemSchema.parse({...row,utterance_id:"line_a"}),b=shortDramaSourceInventoryItemSchema.parse({...row,utterance_id:"line_b"});
 expect(a.artifact).toEqual(b.artifact);expect(a.utterance_id).not.toBe(b.utterance_id);
});
it("accepts only bounded utterance identity on real speech sources",()=>{
 expect(shortDramaSourceInventoryItemSchema.safeParse({...row,utterance_id:"x".repeat(128)}).success).toBe(true);
 for(const utterance_id of ["","x".repeat(129),"../line"] )expect(shortDramaSourceInventoryItemSchema.safeParse({...row,utterance_id}).success).toBe(false);
 expect(shortDramaSourceInventoryItemSchema.safeParse({...row,operation:"visual",artifact:{...row.artifact,kind:"image"},utterance_id:"line_a"}).success).toBe(false);
});
