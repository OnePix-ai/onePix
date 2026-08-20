import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  agentLearningContextSchema,
  agentLearningEvidenceSchema,
  type AgentLearningEvidenceV1,
} from "@onepix/agent-execution";
import {
  MAX_JSON_BYTES,
  ensureTasksRoot,
  readPrivateAtomicJson,
  writeAtomicCanonicalJson,
} from "@onepix/persistence";
import { afterEach, describe, expect, it } from "vitest";

import {
  FileAgentLearningEvidenceStore,
  agentLearningEvidenceFileName,
} from "../../src/utility/agent/sedimentation-store.js";
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(await realpath(tmpdir()), "onepix-agent-learning-"));
  roots.push(root);
  return root;
}

function context() {
  return agentLearningContextSchema.parse({
    admitted_commands: [{ id: "pipeline.execute", version: "1.0.0" }],
    configuration_facts: [],
    library_scope: { kind: "global" },
    pipeline: { id: "standard", version: "1.0.0" },
    render_styles: [],
    schema_version: 1,
    skills: [{ id: "script-to-video", version: "1.0.0" }],
    task_templates: [],
    template_bundles: [{
      digest: "a".repeat(64),
      id: "onepix.16x9.editorial",
      version: "1.0.0",
    }],
  });
}

function evidence(runDigit: string): AgentLearningEvidenceV1 {
  const snapshot = context();
  return agentLearningEvidenceSchema.parse({
    context: snapshot,
    fact_digest: createHash("sha256").update(canonical(snapshot), "utf8").digest("hex"),
    outcome: "completed",
    schema_version: 1,
    source_run_id: `run_${runDigit.repeat(32)}`,
  });
}

describe("FileAgentLearningEvidenceStore", () => {
  it("maps all digest bits into independently persisted confined filenames", async () => {
    const prefix = "a".repeat(58);
    const firstDigest = `${prefix}${"0".repeat(6)}`;
    const secondDigest = `${prefix}${"f".repeat(6)}`;
    const first = agentLearningEvidenceFileName(firstDigest);
    const second = agentLearningEvidenceFileName(secondDigest);
    expect(first).not.toBe(second);
    expect(first).toMatch(/^e[a-z2-7]{52}\.json$/u);
    expect(second).toMatch(/^e[a-z2-7]{52}\.json$/u);
    const root = await temporaryRoot();
    const directory = await ensureTasksRoot(join(root, "learning-evidence"));
    await writeAtomicCanonicalJson(directory.path, first, { digest: firstDigest }, directory.identity);
    await writeAtomicCanonicalJson(directory.path, second, { digest: secondDigest }, directory.identity);
    await expect(readPrivateAtomicJson(directory.path, first, (value) => value, directory.identity))
      .resolves.toEqual({ digest: firstDigest });
    await expect(readPrivateAtomicJson(directory.path, second, (value) => value, directory.identity))
      .resolves.toEqual({ digest: secondDigest });
  });

  it("persists distinct run evidence across restart and exact settlement replay", async () => {
    const root = await temporaryRoot();
    const first = new FileAgentLearningEvidenceStore(root);
    const one = evidence("1");
    await first.record(one);

    const restarted = new FileAgentLearningEvidenceStore(root);
    await restarted.record(evidence("2"));
    const publicationIds = [
      `sediment-memory-${one.fact_digest}`,
      `sediment-knowledge-${one.fact_digest}`,
      `sediment-skill-${one.fact_digest}`,
    ];
    await restarted.markSettled(one.fact_digest, publicationIds);
    await restarted.record(evidence("3"));

    await expect(new FileAgentLearningEvidenceStore(root).get(one.fact_digest)).resolves.toMatchObject({
      publication_ids: publicationIds,
      settled: true,
      source_run_ids: [one.source_run_id, `run_${"2".repeat(32)}`],
    });
  });

  it("serializes two store instances without losing distinct source runs", async () => {
    const root = await temporaryRoot();
    const first = new FileAgentLearningEvidenceStore(root);
    const second = new FileAgentLearningEvidenceStore(root);
    const one = evidence("4");

    await Promise.all([first.record(one), second.record(evidence("5"))]);

    expect((await first.get(one.fact_digest))?.source_run_ids).toEqual([
      `run_${"4".repeat(32)}`,
      `run_${"5".repeat(32)}`,
    ]);
  });

  it("rejects a valid-shaped settled file whose IDs are not deterministic for its fact", async () => {
    const root = await temporaryRoot();
    const store = new FileAgentLearningEvidenceStore(root);
    const item = evidence("9");
    await store.record(item);
    const target = join(root, "learning-evidence", agentLearningEvidenceFileName(item.fact_digest));
    const state = JSON.parse(await readFile(target, "utf8")) as Record<string, unknown>;
    await writeFile(target, `${JSON.stringify({
      ...state,
      publication_ids: [`sediment-memory-${item.fact_digest}`],
      settled: true,
    })}\n`, { encoding: "utf8", mode: 0o600 });

    await expect(store.get(item.fact_digest)).rejects.toThrow("Agent learning evidence storage unavailable");
  });

  it("rejects duplicate-key, symlink, and non-private evidence through the shared atomic boundary", async () => {
    const root = await temporaryRoot();
    const store = new FileAgentLearningEvidenceStore(root);
    const item = evidence("6");
    await store.record(item);
    const directory = join(root, "learning-evidence");
    const target = join(directory, agentLearningEvidenceFileName(item.fact_digest));
    const original = await readFile(target, "utf8");
    await writeFile(target, original.replace('"settled":false', '"settled":false,"settled":false'), "utf8");
    await expect(store.get(item.fact_digest)).rejects.toThrow("Agent learning evidence storage unavailable");
    await writeFile(target, original, { encoding: "utf8", mode: 0o600 });
    await expect(store.get(item.fact_digest)).resolves.toMatchObject({ fact_digest: item.fact_digest });

    const root2 = await temporaryRoot();
    const store2 = new FileAgentLearningEvidenceStore(root2);
    const second = evidence("7");
    await mkdir(join(root2, "learning-evidence"), { mode: 0o700 });
    await symlink(join(root2, "outside.json"), join(root2, "learning-evidence", agentLearningEvidenceFileName(second.fact_digest)));
    await expect(store2.get(second.fact_digest)).rejects.toThrow("Agent learning evidence storage unavailable");

    const root3 = await temporaryRoot();
    const store3 = new FileAgentLearningEvidenceStore(root3);
    const third = evidence("8");
    await store3.record(third);
    const thirdPath = join(root3, "learning-evidence", agentLearningEvidenceFileName(third.fact_digest));
    await chmod(thirdPath, 0o644);
    await expect(store3.get(third.fact_digest)).rejects.toThrow("Agent learning evidence storage unavailable");

    const root4 = await temporaryRoot();
    const store4 = new FileAgentLearningEvidenceStore(root4);
    const fourth = evidence("9");
    await store4.record(fourth);
    const fourthPath = join(root4, "learning-evidence", agentLearningEvidenceFileName(fourth.fact_digest));
    await writeFile(fourthPath, Buffer.alloc(MAX_JSON_BYTES + 1, 0x20), { mode: 0o600 });
    await expect(store4.get(fourth.fact_digest)).rejects.toThrow("Agent learning evidence storage unavailable");
  });
});

function canonical(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value !== "object") throw new Error("invalid fixture");
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}
