import {mkdtemp,readFile,writeFile,unlink,mkdir,rename} from "node:fs/promises";
import {join} from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {tmpdir} from "node:os";
import {gunzipSync} from "node:zlib";
import {createHash} from "node:crypto";
import {expect,it} from "vitest";
import {appendJsonl,readJsonl} from "./e2e/fixtures/product-entry-jsonl.cjs";
it("preserves ordered original JSONL bytes, counts and SHA through concatenated gzip records",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-jsonl-")),path=join(root,"original.jsonl"),rows=[{text:"NUL\u0000文字"},{text:""},{text:"large original".repeat(1000)}];
 for(const row of rows)appendJsonl(path,row);
 const raw=rows.map(row=>JSON.stringify(row)+"\n").join(""),stored=await readFile(path+".gz"),index=(await readFile(path+".index.jsonl","utf8")).trim().split("\n").map(line=>JSON.parse(line));
 expect(readJsonl(path)).toBe(raw);expect(gunzipSync(stored)).toEqual(Buffer.from(raw));
 expect(index.at(-1)).toMatchObject({count:3,raw_bytes:Buffer.byteLength(raw),stored_bytes:stored.length,raw_sha256:createHash("sha256").update(raw).digest("hex"),stored_sha256:createHash("sha256").update(stored).digest("hex")});
 expect(stored.length+Buffer.byteLength(await readFile(path+".index.jsonl","utf8"))).toBeLessThan(Buffer.byteLength(raw));
 await expect(readFile(path)).rejects.toMatchObject({code:"ENOENT"});
});
it.each(["missing","truncated","order","digest","corrupt"])("rejects %s evidence instead of reading partial records",async kind=>{
 const path=join(await mkdtemp(join(tmpdir(),"onepix-jsonl-bad-")),"original.jsonl");appendJsonl(path,{a:1});appendJsonl(path,{a:2});
 const bytes=await readFile(path+".gz"),index=await readFile(path+".index.jsonl","utf8");
 if(kind==="missing")await unlink(path+".index.jsonl");
 else if(kind==="truncated")await writeFile(path+".gz",bytes.subarray(0,-1));
 else if(kind==="corrupt"){bytes[12]=bytes[12]!^255;await writeFile(path+".gz",bytes);}
 else if(kind==="order")await writeFile(path+".index.jsonl",index.trim().split("\n").reverse().join("\n")+"\n");
 else await writeFile(path+".index.jsonl",index.replace(/"raw_sha256":"[a-f0-9]+"/u,'"raw_sha256":"'+"0".repeat(64)+'"'));
 expect(()=>readJsonl(path)).toThrow();
});
it("continues the same verified original from a fresh process and latches actual write failure",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-jsonl-restart-")),path=join(root,"original.jsonl");appendJsonl(path,{first:true});
 await promisify(execFile)(process.execPath,["-e","require(process.argv[1]).appendJsonl(process.argv[2],{second:true})",new URL("./e2e/fixtures/product-entry-jsonl.cjs",import.meta.url).pathname,path]);
 expect(readJsonl(path)).toBe('{"first":true}\n{"second":true}\n');
 const failed=join(root,"failed.jsonl");appendJsonl(failed,{first:true});await rename(failed+".gz",failed+".retained.gz");await mkdir(failed+".gz");expect(()=>appendJsonl(failed,{bad:true})).toThrow();expect(()=>appendJsonl(failed,{retry:true})).toThrow("jsonl_original_writer_failed");expect(()=>readJsonl(failed)).toThrow();
});
