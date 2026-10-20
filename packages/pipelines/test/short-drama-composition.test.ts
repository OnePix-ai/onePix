import {expect,it} from "vitest";
import {artifactRefSchema,resourceRefSchema} from "@onepix/domain";
import {shortDramaSourceInventoryItemSchema} from "../src/short-drama/composition-sources.js";
const task_id=`task_${"a".repeat(26)}`,media=(kind:"audio"|"image"|"video")=>artifactRefSchema.parse({schema_version:1,task_id,id:`art_${"a".repeat(26)}`,kind,digest:"a".repeat(64)}),receipt=resourceRefSchema.parse({schema_version:1,task_id,id:`res_${"a".repeat(26)}`,digest:"b".repeat(64)});
it("retains exact native visual and dialogue publications with original generation receipts",()=>{
 const row={artifact:media("video"),frame_index:1,operation:"visual",path:"provider/clip.mp4",size_bytes:100,generation_receipt:receipt};expect(shortDramaSourceInventoryItemSchema.parse(row)).toEqual(row);expect(shortDramaSourceInventoryItemSchema.safeParse({...row,generation_receipt:undefined}).success).toBe(false);expect(shortDramaSourceInventoryItemSchema.safeParse({...row,generation_receipt:{...receipt,task_id:"task_foreign"}}).success).toBe(false);expect(shortDramaSourceInventoryItemSchema.safeParse({...row,operation:"speech"}).success).toBe(false);expect(shortDramaSourceInventoryItemSchema.safeParse({...row,artifact:media("audio"),operation:"speech"}).success).toBe(true);
});
it("keeps actual final video and thumbnail publications separate from indexed shot inputs",()=>{
 const row={artifact:media("video"),frame_index:null,operation:"final",path:"media/final.mp4",size_bytes:100,generation_receipt:receipt};expect(shortDramaSourceInventoryItemSchema.safeParse(row).success).toBe(true);expect(shortDramaSourceInventoryItemSchema.safeParse({...row,frame_index:0}).success).toBe(false);expect(shortDramaSourceInventoryItemSchema.safeParse({...row,operation:"thumbnail",artifact:media("image"),path:"media/thumb.png"}).success).toBe(true);
});
