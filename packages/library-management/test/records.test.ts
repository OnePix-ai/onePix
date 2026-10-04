import { describe, expect, test } from "vitest";

import {
  LibraryInputError,
  managedSkillRecordSchema,
  snapshotLibraryAuditEventInput,
  snapshotLibraryMutationCommandInput,
  snapshotLibraryMutationResultInput,
  snapshotLocalLibraryRecordInput,
  snapshotPackagedLibraryRecordInput,
} from "@onepix/library-management";

const AT = "2026-08-12T10:00:00.000Z";
const PROJECT_ID = "project_0123456789abcdefghijklmnop";
const SHA256 = "a".repeat(64);

function compiledWebResearchBundle() {
  const content = "---\nname: web-research\ndescription: Research public sources.\n---\n# Research\n";
  return {
    bundle_digest: "b".repeat(64),
    files: [{
      content,
      digest: "c".repeat(64),
      encoding: "utf8" as const,
      media_type: "text/markdown",
      path: "SKILL.md",
      size_bytes: new TextEncoder().encode(content).byteLength,
    }],
    manifest: {
      capabilities: ["research.web"],
      dependencies: { commands: [{ id: "web.search", version: "1.0.0" }], skills: [] },
      description: "Research public sources.",
      execution: {
        completion_artifact_kinds: ["research-dossier"],
        max_retries: 1,
        max_turns: 8,
        worker_role: "web-research-worker",
      },
      id: "web-research",
      permissions: {
        browser: false,
        credential_slots: [],
        network_hosts: [],
        scripts: false,
        workspace_prefixes: ["research/"],
      },
      schema_version: 2 as const,
      version: "1.0.0",
    },
    schema_version: 2 as const,
  };
}

function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    allowed_tools: [],
    execution: {
      allowed_commands: [{ id: "library.read", version: "1.0.0" }],
      completion_artifact_kinds: ["configuration-receipt"],
      max_retries: 1,
      max_turns: 8,
      worker_role: "library-notes-worker",
    },
    id: "library.notes",
    input_schema: { type: "object" },
    instructions: "Summarize the supplied library entry.",
    output_schema: { type: "object" },
    schema_version: 1,
    version: "1.0.0",
    ...overrides,
  };
}

function record(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    content: "Concise durable preference.",
    created_at: AT,
    id: "memory.preference",
    kind: "memory",
    name: "Preference",
    origin: "human-created",
    revision: 0,
    schema_version: 1,
    scope: { kind: "global" },
    status: "active",
    updated_at: AT,
    ...overrides,
  };
}

function commonRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const { content: _content, kind: _kind, name: _name, status: _status, ...common } = record();
  return { ...common, ...overrides };
}

function expectInvalid(value: unknown, snapshot = snapshotLocalLibraryRecordInput): void {
  try {
    snapshot(value);
    throw new Error("Expected library input to be rejected");
  } catch (error) {
    expect(error).toBeInstanceOf(LibraryInputError);
    expect(error).toMatchObject({ message: "Invalid library input", name: "LibraryInputError" });
  }
}

describe("managed library records", () => {
  test("stores a V2 Skill definition without losing or exposing mutable bundle bytes", () => {
    const parsed = managedSkillRecordSchema.parse({
      ...commonRecord({ id: "skill.web-research" }),
      definition: { bundle: compiledWebResearchBundle(), kind: "bundle-v2" },
      kind: "skill",
      status: "draft",
      validation_issues: [],
    });

    expect(parsed.definition.kind).toBe("bundle-v2");
    if (parsed.definition.kind !== "bundle-v2") throw new Error("Expected a V2 bundle");
    expect(parsed.definition.bundle.bundle_digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(parsed.definition.bundle.files[0]?.content).toContain("# Research");
    expect(Object.isFrozen(parsed.definition.bundle.files[0])).toBe(true);
  });

  test("snapshots every record kind as deeply frozen, strict data", () => {
    const memory = snapshotLocalLibraryRecordInput(record());
    const collection = snapshotLocalLibraryRecordInput(commonRecord({
      description: "Reusable guidance.",
      display_name: "Creative briefing",
      id: "knowledge.creative-briefing",
      kind: "knowledge-collection",
      scope: { kind: "project", project_id: PROJECT_ID },
      status: "active",
      version: "1.0.0",
    }));
    const document = snapshotLocalLibraryRecordInput(commonRecord({
      collection_id: "knowledge.creative-briefing",
      content: "Keep each visual decision tied to the intended audience.",
      display_name: "Audience guidance",
      id: "knowledge.audience-guidance",
      kind: "knowledge-document",
      status: "active",
    }));
    const draft = snapshotLocalLibraryRecordInput(commonRecord({
      id: "skill.library-notes",
      kind: "skill",
      definition: { kind: "manifest-v1", manifest: manifest() },
      status: "draft",
      validation_issues: ["Needs human review before activation"],
    }));

    expect([memory.kind, collection.kind, document.kind, draft.kind]).toEqual([
      "memory",
      "knowledge-collection",
      "knowledge-document",
      "skill",
    ]);
    expect(Object.isFrozen(memory)).toBe(true);
    expect(Object.isFrozen(collection.scope)).toBe(true);
    if (draft.kind !== "skill") throw new Error("Expected a Skill record");
    expect(Object.isFrozen(draft.definition)).toBe(true);
    expect(Reflect.set(memory, "name", "Changed")).toBe(false);
  });

  test("accepts a disabled local projection of a packaged built-in", () => {
    const projection = snapshotLocalLibraryRecordInput(commonRecord({
      description: "Local visibility override.",
      display_name: "Creative briefing",
      id: "knowledge.creative-briefing",
      kind: "knowledge-collection",
      packaged_ref: { id: "knowledge.creative-briefing", version: "1.0.0" },
      status: "disabled",
      version: "1.0.0",
    }));

    expect(projection).toMatchObject({ origin: "human-created", status: "disabled" });
  });

  test("parses packaged records only at the catalog boundary", () => {
    const packaged = record({ origin: "packaged", status: "disabled" });

    expect(snapshotPackagedLibraryRecordInput(packaged)).toMatchObject({ origin: "packaged" });
    expectInvalid(packaged);
  });

  test("rejects unsafe, malformed, executable, and invalid active Skill inputs through one error", () => {
    let getterCalls = 0;
    const accessor = record();
    Object.defineProperty(accessor, "content", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "unsafe";
      },
    });
    const cyclic = record() as Record<string, unknown>;
    cyclic.self = cyclic;
    const sparse = ["valid"];
    sparse.length = 2;

    for (const value of [
      record({ content: "Authorization: Bearer secret-value" }),
      record({ unexpected: true }),
      record({ revision: -1 }),
      record({ content: () => "unsafe" }),
      accessor,
      cyclic,
      record({ content: sparse }),
      record({
        id: "skill.active-invalid",
        kind: "skill",
        definition: { kind: "manifest-v1", manifest: manifest() },
        status: "active",
        validation_issues: ["Invalid tool reference"],
      }),
    ]) {
      expectInvalid(value);
    }
    expect(getterCalls).toBe(0);
  });

  test("enforces the exact UTF-8 record budget", () => {
    const atLimit = record({ content: "界".repeat(10_922) + "aa" });
    const overLimit = record({ content: "界".repeat(10_922) + "aaa" });

    expect(snapshotLocalLibraryRecordInput(atLimit).kind).toBe("memory");
    expectInvalid(overLimit);
  });

  test("enforces UTF-8 byte limits for every bounded library text field", () => {
    const at128 = "界".repeat(42) + "aa";
    const over128 = `${at128}a`;
    const at1024 = "界".repeat(341) + "a";
    const over1024 = `${at1024}a`;
    const at192 = "界".repeat(64);
    const over192 = `${at192}a`;
    const at256 = "界".repeat(85) + "a";
    const over256 = `${at256}a`;
    const at262144 = "界".repeat(87_381) + "a";
    const over262144 = `${at262144}a`;

    expect(snapshotLocalLibraryRecordInput(record({ name: at128 })).kind).toBe("memory");
    expectInvalid(record({ name: over128 }));
    expect(snapshotLocalLibraryRecordInput(commonRecord({
      description: at1024,
      display_name: at128,
      id: "knowledge.byte-limits",
      kind: "knowledge-collection",
      status: "active",
      version: "1.0.0",
    })).kind).toBe("knowledge-collection");
    expectInvalid(commonRecord({
      description: over1024,
      display_name: "Byte limits",
      id: "knowledge.byte-limits",
      kind: "knowledge-collection",
      status: "active",
      version: "1.0.0",
    }));
    expect(snapshotLocalLibraryRecordInput(commonRecord({
      collection_id: "knowledge.byte-limits",
      content: "Guidance",
      display_name: at192,
      id: "knowledge.byte-document",
      kind: "knowledge-document",
      status: "active",
    })).kind).toBe("knowledge-document");
    expectInvalid(commonRecord({
      collection_id: "knowledge.byte-limits",
      content: "Guidance",
      display_name: over192,
      id: "knowledge.byte-document",
      kind: "knowledge-document",
      status: "active",
    }));
    expect(snapshotLocalLibraryRecordInput(commonRecord({
      collection_id: "knowledge.byte-limits",
      content: at262144,
      display_name: "Byte document",
      id: "knowledge.byte-content",
      kind: "knowledge-document",
      status: "active",
    })).kind).toBe("knowledge-document");
    expectInvalid(commonRecord({
      collection_id: "knowledge.byte-limits",
      content: over262144,
      display_name: "Byte document",
      id: "knowledge.byte-content",
      kind: "knowledge-document",
      status: "active",
    }));
    expect(snapshotLocalLibraryRecordInput(commonRecord({
      id: "skill.byte-limits",
      kind: "skill",
      definition: { kind: "manifest-v1", manifest: manifest() },
      status: "draft",
      validation_issues: [at256],
    })).kind).toBe("skill");
    expectInvalid(commonRecord({
      id: "skill.byte-limits",
      kind: "skill",
      definition: { kind: "manifest-v1", manifest: manifest() },
      status: "draft",
      validation_issues: [over256],
    }));
  });
});

describe("library mutations", () => {
  test("snapshots strict commands and results with a matching immutable upsert record", () => {
    const command = snapshotLibraryMutationCommandInput({
      actor: "human",
      expected_revision: null,
      operation: "upsert",
      record: record(),
      record_id: "memory.preference",
      schema_version: 1,
    });
    const result = snapshotLibraryMutationResultInput({
      record: record(),
      schema_version: 1,
      status: "applied",
    });

    expect(command.operation).toBe("upsert");
    expect(Object.isFrozen(command)).toBe(true);
    expect(result.status).toBe("applied");
    expect(() => snapshotLibraryMutationCommandInput({ ...command, record_id: "memory.other" })).toThrow(LibraryInputError);
    expect(() => snapshotLibraryMutationCommandInput({
      actor: "human",
      expected_revision: null,
      operation: "upsert",
      record_id: "memory.preference",
      schema_version: 1,
    })).toThrow(LibraryInputError);
  });
});

describe("library audit event", () => {
  test("snapshots a strict immutable audit event without record content", () => {
    const event = snapshotLibraryAuditEventInput({
      action: "upsert",
      actor: "human",
      event_id: "library-event.1",
      previous_digest: null,
      record_id: "memory.preference",
      result: "applied",
      resulting_digest: SHA256,
      schema_version: 1,
      timestamp: AT,
    });

    expect(event).toMatchObject({ action: "upsert", previous_digest: null, result: "applied" });
    expect(Object.isFrozen(event)).toBe(true);
    expect(() => snapshotLibraryAuditEventInput({ ...event, content: "forbidden" })).toThrow(LibraryInputError);
    expect(() => snapshotLibraryAuditEventInput({
      ...event,
      action: "delete",
      resulting_digest: SHA256,
    })).toThrow(LibraryInputError);
    expect(() => snapshotLibraryAuditEventInput({
      ...event,
      previous_digest: null,
      result: "denied",
      resulting_digest: SHA256,
    })).toThrow(LibraryInputError);
    expect(snapshotLibraryAuditEventInput({
      ...event,
      action: "delete",
      resulting_digest: null,
    }).result).toBe("applied");
    expect(snapshotLibraryAuditEventInput({
      ...event,
      previous_digest: SHA256,
      result: "denied",
      resulting_digest: SHA256,
    }).result).toBe("denied");
  });
});
