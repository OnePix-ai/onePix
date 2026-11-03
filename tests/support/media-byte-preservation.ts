import {createHash} from "node:crypto";

/** Fixture evidence captures both byte identities at the actual comparison point. */
export function inspectMediaBytePreservation(original:Uint8Array,current:Uint8Array){
 const inspect=(bytes:Uint8Array)=>({size_bytes:bytes.byteLength,sha256:createHash("sha256").update(bytes).digest("hex"),constructor:bytes.constructor.name});
 const before=inspect(original),after=inspect(current);
 return{preserved:before.size_bytes===after.size_bytes&&before.sha256===after.sha256,original:before,current:after};
}
