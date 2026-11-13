import { z } from "zod";
import { resourceIdSchema } from "@onepix/domain";
import { openPinnedFile, pinResourcesRoot } from "./blob-store.js";
const document = z.object({ content: z.string().min(1).max(1_000_000), display_name: z.string().min(1).max(256), document_id: resourceIdSchema }).strict();
const collection = z.object({ schema_version: z.literal(1), collection_id: resourceIdSchema, description: z.string().max(4096), display_name: z.string().min(1).max(256), version: z.string().regex(/^\d+\.\d+\.\d+$/u), documents: z.array(document).min(1).max(64) }).strict();
// The typed resource owner performs the final strict example/check validation.
const example = z.object({ id: resourceIdSchema, input: z.string().min(1).max(8192), execution: z.unknown().optional(), criteria: z.array(z.object({ id: resourceIdSchema, instruction: z.string().min(1).max(2048), assessment: z.enum(["deterministic","semantic"]).optional(), evidence_modality: z.enum(["text","visual","audio"]).optional() }).strict()).min(1).max(8) }).strict();
const examples = z.object({ schema_version: z.literal(1), skills: z.record(resourceIdSchema, z.array(example).min(1).max(16)) }).strict();
async function read(root: string, segments: string[]) {
  const file = await openPinnedFile(root, segments, 1_000_000);
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(file.bytes), value: unknown = JSON.parse(text);
    if (text !== `${JSON.stringify(value, null, 2)}\n`) throw new TypeError("Packaged source must retain its canonical JSON bytes");
    return { value, digest: file.sha256, bytes: new Uint8Array(file.bytes) };
  }
  finally { await file.close(); }
}
/** Fixed package paths only; this does not expose an arbitrary model file reader. */
export async function loadPackagedKnowledgeSources(resourcesRoot: string) {
  const root = pinResourcesRoot(resourcesRoot), collections = [];
  for (const name of ["creative-briefing", "video-storytelling", "production-common-sense", "production-repair", "source-material-editing", "production-templates"]) {
    const source = await read(root, ["knowledge", `${name}.v1.json`]);
    const body = collection.parse(source.value);
    if (body.collection_id !== name || new Set(body.documents.map(doc => doc.document_id)).size !== body.documents.length) throw new TypeError("Packaged knowledge inventory is inconsistent");
    collections.push({ body, digest: source.digest, bytes: source.bytes, path: `knowledge/${name}.v1.json` });
  }
  return collections;
}
export async function loadPackagedResourceExamples(resourcesRoot: string) {
  const source = await read(pinResourcesRoot(resourcesRoot), ["agent-resource-examples.v1.json"]);
  return { body: examples.parse(source.value), digest: source.digest, bytes: source.bytes };
}
