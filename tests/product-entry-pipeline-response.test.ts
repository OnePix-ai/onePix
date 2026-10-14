import {mkdir,mkdtemp,readFile} from "node:fs/promises";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {expect,it,vi} from "vitest";
import http from "node:http";
import childProcess from "node:child_process";
import {PNG} from "pngjs";
import {openAiImageResponseSchema,parseOpenAiImageProviderJson} from "../packages/provider-adapters/src/openai-image/schemas.js";
import {encodeControlledImageResponse,listenProductEntryPipelineModel} from "./e2e/fixtures/product-entry-pipeline-model.js";
import {readJsonl} from "./e2e/fixtures/product-entry-jsonl.cjs";

it("encodes real PNG bytes through the current production decoder without HTTP or FFmpeg",async()=>{
 const server=vi.spyOn(http,"createServer"),process=vi.spyOn(childProcess,"execFile");
 try {
  const source=await readFile("resources/brand/onepix-icon-1024.png");
  const bytes=Buffer.from(encodeControlledImageResponse(source,1728000000));
  const parsed=openAiImageResponseSchema.parse(parseOpenAiImageProviderJson(bytes));
  expect(parsed.created).toBe(1728000000);
  const decoded=Buffer.from(parsed.data[0]!.b64_json,"base64");
  expect(decoded).toEqual(source);
  const png=PNG.sync.read(decoded);expect([png.width,png.height]).toEqual([1024,1024]);
  expect(()=>openAiImageResponseSchema.parse({data:parsed.data})).toThrow();
  expect(server).not.toHaveBeenCalled();expect(process).not.toHaveBeenCalled();
 }finally {server.mockRestore();process.mockRestore();}
});

it.runIf(process.env.ONEPIX_ENTRY_RESPONSE_HTTP==="1")("returns the current provider response contract for the real controlled portrait image",async()=>{
 await mkdir("test-results/native-evidence",{recursive:true});
 const root=await mkdtemp("test-results/native-evidence/portrait-response-"),model=await listenProductEntryPipelineModel(join(root,"model.jsonl"));
 try{
  const response=await fetch(`${model.origin}/v1/images/generations`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({model:"gpt-image-2",size:"1088x1920",prompt:"Original brand source",n:1})});
  expect(response.status).toBe(200);
  const bytes=Buffer.from(await response.arrayBuffer()),parsed=openAiImageResponseSchema.parse(JSON.parse(bytes.toString()));
  expect(parsed.created).toBeGreaterThan(0);
  expect(Buffer.from(parsed.data[0]!.b64_json,"base64")).toEqual(await readFile(join(root,"controlled-provider-1088x1920.png")));
  expect(model.calls).toHaveLength(1);
  const records=readJsonl(join(root,"model.jsonl")).trim().split("\n").map(line=>JSON.parse(line));
  expect(records.at(-1).response).toEqual({body_utf8:bytes.toString(),byte_count:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")});
 }finally{await model.close();}
});
