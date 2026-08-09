import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
const B64=/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;
export interface ReviewedTemplateSource { readonly path:string; readonly sha256:string; readonly source_gzip_base64:string; readonly source_size:number }
export function decodeReviewedTemplateSource(v:ReviewedTemplateSource):Buffer { if(!B64.test(v.source_gzip_base64)||v.source_gzip_base64.length%4) throw new TypeError("invalid base64"); if(!Number.isInteger(v.source_size)||v.source_size<1||v.source_size>65536) throw new RangeError("source size too large"); const c=Buffer.from(v.source_gzip_base64,"base64"); if(c.length>32768) throw new RangeError("compressed source too large"); const b=gunzipSync(c,{maxOutputLength:65536}); if(b.length!==v.source_size) throw new TypeError("source size differs"); if(createHash("sha256").update(b).digest("hex")!==v.sha256) throw new TypeError("source digest differs"); return b; }
