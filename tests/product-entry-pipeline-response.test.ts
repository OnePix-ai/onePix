import {ok} from "node:assert/strict";
import {mkdir,mkdtemp,readFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {createHash} from "node:crypto";
import {expect,it,onTestFinished,vi} from "vitest";
import http from "node:http";
import childProcess from "node:child_process";
import {PNG} from "pngjs";
import {openAiImageResponseSchema,parseOpenAiImageProviderJson} from "../packages/provider-adapters/src/openai-image/schemas.js";
import {controlledInteractiveScriptRevision,encodeControlledImageResponse,listenProductEntryPipelineModel} from "./e2e/fixtures/product-entry-pipeline-model.js";
import {assertCreationContinuityGraph,videoCreationDocumentSchema} from "@onepix/domain";
import {readJsonl} from "./e2e/fixtures/product-entry-jsonl.cjs";

it("declares the actual independent two-shot graph before its script review and media request",()=>{
 const original=videoCreationDocumentSchema.parse({schema_version:2,work_kind:"video",id:"entry_work",revision:1,brief:{title:"Source story",objective:"Two independent archive scenes",language:"en-US",output:{schema_version:1,width:1080,height:1920,fps:{numerator:30,denominator:1},duration_frames:1,duration_tolerance_frames:0}},artifacts:[],resource_bindings:[],shots:[],timeline:{clips:[]},audio_tracks:[]});
 const before=structuredClone(original),{document,script}=controlledInteractiveScriptRevision(original);
 expect(()=>assertCreationContinuityGraph(document,["brand_source","source_followup"])).not.toThrow();
 expect(document.shots.map(shot=>({id:shot.id,frames:shot.duration_frames}))).toEqual([{id:"brand_source",frames:90},{id:"source_followup",frames:90}]);
 expect(document.continuity).toEqual({schema_version:1,requirements:[],visual_pins:[],voice_pins:[]});
 expect(document.brief.output.duration_frames).toBe(180);expect(document.revision).toBe(2);
 expect(document.artifacts[0]).toMatchObject({kind:"text",content:script});expect(original).toEqual(before);
 expect(()=>controlledInteractiveScriptRevision(document)).toThrow(/empty_draft/);
});

it("encodes real PNG bytes through the current production decoder without HTTP or FFmpeg",async()=>{
 const server=vi.spyOn(http,"createServer"),process=vi.spyOn(childProcess,"execFile");
 try {
  const source=await readFile("resources/brand/onepix-icon-1024.png");
  const bytes=Buffer.from(encodeControlledImageResponse(source,1728000000));
  const wire=parseOpenAiImageProviderJson(bytes);
  expect(wire).toMatchObject({created:1728000000});
  const parsed=openAiImageResponseSchema.parse(wire);
  const decoded=Buffer.from(parsed.data[0]!.b64_json,"base64");
  expect(decoded).toEqual(source);
  const png=PNG.sync.read(decoded);expect([png.width,png.height]).toEqual([1024,1024]);
  expect(openAiImageResponseSchema.parse({data:parsed.data}).data).toEqual(parsed.data);
  expect(server).not.toHaveBeenCalled();expect(process).not.toHaveBeenCalled();
 }finally {server.mockRestore();process.mockRestore();}
});

it.runIf(process.env.ONEPIX_ENTRY_RESPONSE_HTTP === "1").each([
  ["quick", 1],
  ["interactive", 2],
] as const)("%s mode serves %i distinct portrait images from the canonical icon", async (mode, count) => {
  vi.stubEnv("ONEPIX_PIPELINE_ENTRY", mode);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });

  const source = "resources/brand/onepix-icon-1024.png";
  const sourceDigest = createHash("sha256").update(await readFile(source)).digest("hex");
  const output = resolve("test-results/playwright");
  await mkdir(output, { recursive: true });
  const root = await mkdtemp(join(output, "portrait-response-"));
  const log = join(root, "model.jsonl");
  const model = await listenProductEntryPipelineModel(log);
  onTestFinished(() => model.close());

  const imageDigests = new Set<string>();
  for (let index = 0; index < count; index += 1) {
    const response = await fetch(`${model.origin}/v1/images/generations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-image-2", size: "1088x1920", prompt: "Original brand source", n: 1 }),
    });
    expect(response.status).toBe(200);
    const bytes = Buffer.from(await response.arrayBuffer());
    const wire = parseOpenAiImageProviderJson(bytes);
    ok(wire !== null && typeof wire === "object" && "created" in wire && typeof wire.created === "number");
    expect(wire.created).toBeGreaterThan(0);
    const parsed = openAiImageResponseSchema.parse(wire);
    const image = Buffer.from(parsed.data[0]!.b64_json, "base64");
    const png = PNG.sync.read(image);
    expect([png.width, png.height]).toEqual([1088, 1920]);
    const suffix = index === 0 ? "" : `-${index}`;
    expect(image).toEqual(await readFile(join(root, `controlled-provider${suffix}-1088x1920.png`)));
    imageDigests.add(createHash("sha256").update(image).digest("hex"));

    const record = JSON.parse(readJsonl(log).trim().split("\n").at(-1)!);
    expect(JSON.parse(record.content)).toMatchObject({ source, source_sha256: sourceDigest });
    expect(record.response).toEqual({
      body_utf8: bytes.toString(),
      byte_count: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  expect(model.calls).toHaveLength(count);
  expect(imageDigests.size).toBe(count);
});
