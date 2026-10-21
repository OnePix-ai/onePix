import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import * as persistence from "../src/index.js";
import { canonicalCreationValue, pipelineRunCompositionRecordSchema } from "@onepix/application";
import { pipelineRunCompositionFixture } from "../../application/test/pipeline-run-composition-fixture.js";
const digest = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
function fixture() {
  const raw = pipelineRunCompositionFixture();
  raw.request_digest = digest(raw.request); raw.checkpoint.request_sha256 = raw.request_digest;
  raw.checkpoint_digest = digest(raw.checkpoint); raw.document_digest = digest(raw.document);
  return pipelineRunCompositionRecordSchema.parse(raw);
}
it("retains exact original standalone work across reconstruction and rejects same-ID replacement", async () => {
  expect(persistence).toHaveProperty("FilePipelineRunCompositionStore");
  const root = await mkdtemp(join(tmpdir(), "onepix-pipeline-owner-"));
  try {
    const original = fixture(), store = new persistence.FilePipelineRunCompositionStore(root);
    await store.admit(original);
    expect(await new persistence.FilePipelineRunCompositionStore(root).get(original.id)).toEqual(original);
    await expect(store.admit({ ...original, workspace_root_digest: "b".repeat(64) })).rejects.toThrow(/conflict/u);
    const changed = structuredClone(original); changed.document.brief.title = "篡改";
    await expect(store.admit(changed)).rejects.toThrow(/digest/u);
    expect(await store.get(original.id)).toEqual(original);
  } finally { await rm(root, { recursive: true, force: true }); }
});
it("rejects a substituted original request or checkpoint without publishing an owner", async () => {
  expect(persistence).toHaveProperty("FilePipelineRunCompositionStore");
  const root = await mkdtemp(join(tmpdir(), "onepix-pipeline-owner-digest-"));
  try {
    const original = fixture(), store = new persistence.FilePipelineRunCompositionStore(root);
    await expect(store.admit({ ...original, request: { ...original.request, input: { text: "篡改" } } })).rejects.toThrow(/digest/u);
    await expect(store.admit({ ...original, checkpoint: { ...original.checkpoint, context: { ...original.checkpoint.context, injected: true } } })).rejects.toThrow(/digest/u);
    expect(await store.get(original.id)).toBeUndefined();
  } finally { await rm(root, { recursive: true, force: true }); }
});
it("retains an authenticated creation production seal independently of the next live phase",async()=>{
 const {creationPipelineProductionFixture}=await import("./pipeline-production-fixture.js"),root=await mkdtemp(join(tmpdir(),"onepix-creation-seal-"));try{
 const {owner,record}=creationPipelineProductionFixture(),plan=record.plan,store=new persistence.FilePipelineRunCompositionStore(root);await store.admit(owner);await store.sealProduction(record as never);expect((await new persistence.FilePipelineRunCompositionStore(root).getProduction(owner.id))?.plan).toEqual(plan);
 await expect(store.sealProduction({...record,creation_seal:{...record.creation_seal,allowance:{max_calls:1000}}} as never)).rejects.toThrow(/binding/u);
 }finally{await rm(root,{recursive:true,force:true});}
});
