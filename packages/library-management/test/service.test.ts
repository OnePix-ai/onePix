import { createHash } from "node:crypto";

import {
  LibraryManagementService,
  LibraryServiceError,
  type LibraryApprovalStore,
  type LibraryAuditEventV1,
  type LibraryAuditStore,
  type LibraryDigestPort,
  type LibraryIdSource,
  type LibraryMaterializationPort,
  type LibraryMutationCommandV1,
  type LibraryRecordRepository,
  type LibrarySkillValidationPort,
  type ManagedLibraryRecordV1,
  type ManagedSkillRecordV2,
  type PackagedLibraryCatalog,
  type PendingLibraryApprovalV1,
} from "@onepix/library-management";
import { beforeEach, describe, expect, test } from "vitest";

const AT = "2026-08-12T10:00:00.000Z";
const LATER = "2026-08-12T10:02:00.000Z";

function memory(overrides: Record<string, unknown> = {}): ManagedLibraryRecordV1 {
  return {
    content: "Durable preference.",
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
  } as ManagedLibraryRecordV1;
}

function manifest() {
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
    input_schema: { type: "object" as const },
    instructions: "Summarize the supplied library entry.",
    output_schema: { type: "object" as const },
    schema_version: 1 as const,
    version: "1.0.0",
  };
}

function compiledWebResearchBundle(content = "---\nname: web-research\ndescription: Research public sources.\n---\n# Research\n") {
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

function skill(overrides: Record<string, unknown> = {}): ManagedSkillRecordV2 {
  return {
    created_at: AT,
    id: "skill.library-notes",
    kind: "skill",
    definition: { kind: "manifest-v1", manifest: manifest() },
    origin: "agent-created",
    revision: 0,
    schema_version: 1,
    scope: { kind: "global" },
    status: "draft",
    updated_at: AT,
    validation_issues: [],
    ...overrides,
  } as ManagedSkillRecordV2;
}

function v2Skill(): ManagedSkillRecordV2 {
  const { definition: _definition, ...base } = skill();
  return {
    ...base,
    definition: { bundle: compiledWebResearchBundle(), kind: "bundle-v2" },
    id: "skill.web-research",
  } as ManagedSkillRecordV2;
}

function packagedCollection(overrides: Record<string, unknown> = {}): ManagedLibraryRecordV1 {
  return {
    created_at: AT,
    description: "Packaged guidance.",
    display_name: "Creative briefing",
    id: "knowledge.creative-briefing",
    kind: "knowledge-collection",
    origin: "packaged",
    revision: 0,
    schema_version: 1,
    scope: { kind: "global" },
    status: "active",
    updated_at: AT,
    version: "1.0.0",
    ...overrides,
  } as ManagedLibraryRecordV1;
}

function command(
  operation: LibraryMutationCommandV1["operation"],
  overrides: Partial<LibraryMutationCommandV1> = {},
): LibraryMutationCommandV1 {
  return {
    actor: "human",
    expected_revision: operation === "upsert" ? null : 0,
    operation,
    record_id: "memory.preference",
    schema_version: 1,
    ...(operation === "upsert" ? { record: memory() } : {}),
    ...overrides,
  };
}

class Records implements LibraryRecordRepository {
  readonly values = new Map<string, ManagedLibraryRecordV1>();
  readonly writes: ManagedLibraryRecordV1[] = [];
  readonly calls: string[] = [];
  forceConflict = false;
  beforeCommit: (() => void) | undefined;
  getCount = 0;
  onGet: ((count: number) => void) | undefined;

  async commit(record: ManagedLibraryRecordV1, expectedRevision: number | null): Promise<boolean> {
    this.calls.push(`commit:${record.id}:${record.revision}:${expectedRevision ?? "null"}`);
    this.beforeCommit?.();
    if (this.forceConflict) return false;
    const current = this.values.get(record.id);
    if (expectedRevision === null ? current !== undefined || record.revision !== 0 :
      current?.revision !== expectedRevision || record.revision !== expectedRevision + 1) return false;
    this.values.set(record.id, structuredClone(record));
    this.writes.push(structuredClone(record));
    return true;
  }

  async delete(recordId: string, expectedRevision: number): Promise<boolean> {
    this.calls.push(`delete:${recordId}:${expectedRevision}`);
    if (this.forceConflict || this.values.get(recordId)?.revision !== expectedRevision) return false;
    this.values.delete(recordId);
    return true;
  }

  async get(recordId: string): Promise<ManagedLibraryRecordV1 | undefined> {
    this.getCount += 1;
    this.onGet?.(this.getCount);
    const value = this.values.get(recordId);
    return value === undefined ? undefined : structuredClone(value);
  }

  async list(): Promise<readonly ManagedLibraryRecordV1[]> {
    return [...this.values.values()].map((value) => structuredClone(value));
  }
}

class Approvals implements LibraryApprovalStore {
  readonly values = new Map<string, PendingLibraryApprovalV1>();

  async create(value: PendingLibraryApprovalV1): Promise<void> {
    this.values.set(value.approval_id, structuredClone(value));
  }

  async delete(approvalId: string): Promise<boolean> {
    return this.values.delete(approvalId);
  }

  async get(approvalId: string): Promise<PendingLibraryApprovalV1 | undefined> {
    const value = this.values.get(approvalId);
    return value === undefined ? undefined : structuredClone(value);
  }

  async list(limit: number) {
    return [...this.values.values()].slice(0, limit).map((value) => ({
      actor: value.command.actor as "agent",
      approval_id: value.approval_id,
      created_at: value.created_at,
      expected_revision: value.command.expected_revision,
      expires_at: value.expires_at,
      operation: value.command.operation,
      record_id: value.command.record_id,
      schema_version: 1 as const,
    }));
  }
}

class Audits implements LibraryAuditStore {
  readonly events: LibraryAuditEventV1[] = [];
  readonly calls: string[];

  constructor(calls: string[]) {
    this.calls = calls;
  }

  async append(event: LibraryAuditEventV1): Promise<void> {
    this.calls.push(`audit:${event.result}`);
    this.events.push(structuredClone(event));
  }

  async list(recordId: string, limit: number): Promise<readonly LibraryAuditEventV1[]> {
    return this.events.filter((event) => event.record_id === recordId).slice(-limit).reverse();
  }
}

class Catalog implements PackagedLibraryCatalog {
  readonly values = new Map<string, ManagedLibraryRecordV1>();

  get(recordId: string): ManagedLibraryRecordV1 | undefined {
    const value = this.values.get(recordId);
    return value === undefined ? undefined : structuredClone(value);
  }

  list(): readonly ManagedLibraryRecordV1[] {
    return [...this.values.values()].map((value) => structuredClone(value));
  }
}

class Digest implements LibraryDigestPort {
  readonly inputs: unknown[] = [];

  async digest(value: unknown): Promise<string> {
    this.inputs.push(structuredClone(value));
    return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
  }
}

class Ids implements LibraryIdSource {
  #approval = 0;
  #event = 0;

  nextApprovalId(): string {
    this.#approval += 1;
    return `approval.${this.#approval}`;
  }

  nextAuditEventId(): string {
    this.#event += 1;
    return `audit.${this.#event}`;
  }
}

class Materialization implements LibraryMaterializationPort {
  readonly calls: string[];
  entered: (() => void) | undefined;
  fail = false;
  gate: Promise<void> | undefined;
  readonly previous: (ManagedLibraryRecordV1 | undefined)[] = [];

  constructor(calls: string[]) {
    this.calls = calls;
  }

  async apply(previous: ManagedLibraryRecordV1 | undefined, next: ManagedLibraryRecordV1): Promise<void> {
    this.calls.push(`apply:${next.id}:${next.revision}:${next.status}`);
    this.previous.push(previous === undefined ? undefined : structuredClone(previous));
    this.entered?.();
    if (this.gate !== undefined) await this.gate;
    if (this.fail) throw new Error(`raw materializer detail: ${next.id}`);
  }

  async remove(previous: ManagedLibraryRecordV1): Promise<void> {
    this.calls.push(`remove:${previous.id}:${previous.revision}`);
    if (this.fail) throw new Error(`raw materializer detail: ${previous.id}`);
  }
}

class Skills implements LibrarySkillValidationPort {
  issues: readonly string[] = [];
  readonly activations: readonly ManagedSkillRecordV2[][] = [];

  async validate(_record: ManagedSkillRecordV2): Promise<readonly string[]> {
    return this.issues;
  }

  async activate(records: readonly ManagedSkillRecordV2[]): Promise<void> {
    (this.activations as ManagedSkillRecordV2[][]).push(structuredClone([...records]));
  }
}

let now = AT;
let records: Records;
let approvals: Approvals;
let audits: Audits;
let catalog: Catalog;
let materialization: Materialization;
let skills: Skills;
let service: LibraryManagementService;

beforeEach(() => {
  records = new Records();
  approvals = new Approvals();
  catalog = new Catalog();
  materialization = new Materialization(records.calls);
  audits = new Audits(records.calls);
  skills = new Skills();
  now = AT;
  service = new LibraryManagementService({
    approvalLifetimeMs: 60_000,
    approvals,
    audit: audits,
    clock: { now: () => now },
    digest: new Digest(),
    ids: new Ids(),
    materialization,
    packaged: catalog,
    records,
    skills,
  });
});

describe("LibraryManagementService human policy", () => {
  test("projects bounded persisted Agent approvals without candidate bodies", async () => {
    records.values.set("memory.preference", memory());
    await service.mutate(command("delete", {
      actor: "agent",
      expected_revision: 0,
    }));

    await expect(service.pendingApprovals(100)).resolves.toEqual([{
      actor: "agent",
      approval_id: "approval.1",
      created_at: AT,
      expected_revision: 0,
      expires_at: "2026-08-12T10:01:00.000Z",
      operation: "delete",
      record_id: "memory.preference",
      schema_version: 1,
    }]);
    expect(JSON.stringify(await service.pendingApprovals(100)))
      .not.toContain("Durable preference.");
    await expect(service.pendingApprovals(101)).rejects.toThrow("Library service operation failed");
  });

  test("creates, revises, and deletes at exact revisions with commit-materialize-audit ordering", async () => {
    const created = await service.mutate(command("upsert"));
    now = LATER;
    const updated = await service.mutate(command("upsert", {
      expected_revision: 0,
      record: memory({ content: "Updated preference.", revision: 88 }),
    }));
    const deleted = await service.mutate(command("delete", { expected_revision: 1 }));

    expect(created).toMatchObject({ status: "applied", record: { revision: 0, created_at: AT } });
    expect(updated).toMatchObject({
      status: "applied",
      record: { content: "Updated preference.", created_at: AT, revision: 1, updated_at: LATER },
    });
    expect(deleted).toEqual({ record: null, schema_version: 1, status: "applied" });
    expect(records.calls).toEqual([
      "commit:memory.preference:0:null", "apply:memory.preference:0:active", "audit:applied",
      "commit:memory.preference:1:0", "apply:memory.preference:1:active", "audit:applied",
      "commit:memory.preference:2:1", "remove:memory.preference:1",
      "delete:memory.preference:2", "audit:applied",
    ]);
    expect(audits.events.map((event) => [event.previous_digest, event.resulting_digest])).toEqual([
      [null, expect.stringMatching(/^[a-f0-9]{64}$/u)],
      [expect.stringMatching(/^[a-f0-9]{64}$/u), expect.stringMatching(/^[a-f0-9]{64}$/u)],
      [expect.stringMatching(/^[a-f0-9]{64}$/u), null],
    ]);
  });

  test("returns and audits a CAS conflict without materializing", async () => {
    records.values.set("memory.preference", memory());
    records.forceConflict = true;

    const result = await service.mutate(command("upsert", {
      expected_revision: 0,
      record: memory({ content: "Candidate survives outside the service." }),
    }));

    expect(result).toEqual({ current: memory(), schema_version: 1, status: "conflict" });
    expect(records.calls).toEqual(["commit:memory.preference:1:0", "audit:conflict"]);
    expect(audits.events[0]).toMatchObject({
      actor: "human",
      previous_digest: expect.stringMatching(/^[a-f0-9]{64}$/u),
      result: "conflict",
      resulting_digest: expect.stringMatching(/^[a-f0-9]{64}$/u),
    });
  });

  test("binds CAS to the initially observed revision across an intervening writer", async () => {
    records.values.set("memory.preference", memory());
    records.onGet = (count) => {
      if (count === 2) {
        records.values.set("memory.preference", memory({ content: "Concurrent update.", revision: 1 }));
      }
    };
    records.beforeCommit = () => {
      records.beforeCommit = undefined;
      if (records.getCount === 1) {
        records.values.set("memory.preference", memory({ content: "Concurrent update.", revision: 1 }));
      }
    };

    const result = await service.mutate(command("upsert", {
      expected_revision: 0,
      record: memory({ content: "Stale candidate." }),
    }));

    expect(result).toEqual({
      current: memory({ content: "Concurrent update.", revision: 1 }),
      schema_version: 1,
      status: "conflict",
    });
    expect(records.calls.some((call) => call.startsWith("apply:"))).toBe(false);
  });

  test("serializes mutations through one service queue", async () => {
    let release!: () => void;
    let entered!: () => void;
    const firstEntered = new Promise<void>((resolve) => { entered = resolve; });
    materialization.gate = new Promise<void>((resolve) => { release = resolve; });
    materialization.entered = entered;
    const first = service.mutate(command("upsert"));
    await firstEntered;
    const second = service.mutate(command("upsert", {
      expected_revision: 0,
      record: memory({ content: "Second." }),
    }));

    expect(records.writes).toHaveLength(1);
    release();
    await expect(first).resolves.toMatchObject({ status: "applied" });
    await expect(second).resolves.toMatchObject({ status: "applied", record: { revision: 1 } });
  });
});

describe("LibraryManagementService Agent approval policy", () => {
  test("binds approval to every byte of the current V2 Skill bundle", async () => {
    const candidate = v2Skill();
    records.values.set(candidate.id, candidate);
    const pending = await service.mutate(command("activate", {
      actor: "agent",
      record_id: candidate.id,
    }));
    if (pending.status !== "approval_required") throw new Error("Expected pending approval");
    const tampered = structuredClone(candidate) as unknown as {
      definition: { bundle: { files: Array<{ content: string }> } };
    };
    tampered.definition.bundle.files[0]!.content = compiledWebResearchBundle()
      .files[0]!.content.replace("# Research", "# Researcg");
    records.values.set(candidate.id, tampered as unknown as ManagedLibraryRecordV1);

    await expect(service.approve(pending.approval_id)).rejects.toMatchObject({ code: "approval_error" });
  });

  test("allows Agent create and draft update without approval", async () => {
    const created = await service.mutate(command("upsert", {
      actor: "agent",
      record: skill(),
      record_id: "skill.library-notes",
    }));
    const revised = await service.mutate(command("upsert", {
      actor: "agent",
      expected_revision: 0,
      record: skill({
        definition: {
          kind: "manifest-v1",
          manifest: { ...manifest(), instructions: "Revised." },
        },
      }),
      record_id: "skill.library-notes",
    }));

    expect(created).toMatchObject({ status: "applied", record: { revision: 0, status: "draft" } });
    expect(revised).toMatchObject({ status: "applied", record: { revision: 1, status: "draft" } });
    expect(approvals.values).toHaveLength(0);
  });

  test.each(["activate", "delete", "disable", "restore"] as const)(
    "requires approval for Agent %s",
    async (operation) => {
      const current = operation === "restore"
        ? packagedCollection({ origin: "human-created", packaged_ref: { id: "knowledge.creative-briefing", version: "1.0.0" }, status: "disabled" })
        : operation === "activate" ? skill() : memory();
      records.values.set(current.id, current);
      if (operation === "restore") catalog.values.set(current.id, packagedCollection());

      const result = await service.mutate(command(operation, {
        actor: "agent",
        record_id: current.id,
      }));

      expect(result).toEqual({
        approval_id: "approval.1",
        expires_at: "2026-08-12T10:01:00.000Z",
        schema_version: 1,
        status: "approval_required",
      });
      expect(records.calls).toEqual(["audit:approval-required"]);
      expect(approvals.values.get("approval.1")).toMatchObject({
        approval_id: "approval.1",
        command: { actor: "agent", operation, record_id: current.id },
        command_digest: expect.stringMatching(/^[a-f0-9]{64}$/u),
      });
      expect(Object.keys(audits.events[0] ?? {})).toEqual([
        "action", "actor", "event_id", "previous_digest", "record_id", "result",
        "resulting_digest", "schema_version", "timestamp",
      ]);
    },
  );

  test("requires approval before an Agent replaces an active record", async () => {
    records.values.set("memory.preference", memory());

    const result = await service.mutate(command("upsert", {
      actor: "agent",
      expected_revision: 0,
      record: memory({ content: "Agent replacement.", origin: "agent-created" }),
    }));

    expect(result).toMatchObject({ status: "approval_required" });
    expect(records.writes).toHaveLength(0);
  });

  test("rejects a caller-supplied approval identity instead of persisting an unbound command", async () => {
    records.values.set("memory.preference", memory());

    await expect(service.mutate(command("delete", {
      actor: "agent",
      approval_id: "approval.attacker",
    }))).rejects.toMatchObject({ code: "approval_error" });

    expect(approvals.values).toHaveLength(0);
    expect(audits.events).toHaveLength(0);
  });

  test.each([
    { existing: false, label: "create", candidate: skill({ status: "active" }) },
    { existing: true, label: "draft replacement", candidate: skill({ status: "active" }) },
  ])("rejects an Agent active Skill $label instead of bypassing activation approval", async ({ candidate, existing }) => {
    if (existing) records.values.set(candidate.id, skill());

    await expect(service.mutate(command("upsert", {
      actor: "agent",
      expected_revision: existing ? 0 : null,
      record: candidate,
      record_id: candidate.id,
    }))).rejects.toMatchObject({ code: "approval_error" });

    expect(materialization.calls).toHaveLength(0);
    expect(skills.activations).toHaveLength(0);
  });

  test("approves the exact bound command and records the human approval in the applied audit", async () => {
    records.values.set("memory.preference", memory());
    const pending = await service.mutate(command("delete", { actor: "agent" }));
    if (pending.status !== "approval_required") throw new Error("Expected pending approval");

    const result = await service.approve(pending.approval_id);

    expect(result).toEqual({ record: null, schema_version: 1, status: "applied" });
    expect(approvals.values.has(pending.approval_id)).toBe(false);
    expect(audits.events.at(-1)).toMatchObject({ actor: "human", result: "applied" });
  });

  test("denies by deleting the candidate and appending a digest-preserving event", async () => {
    records.values.set("memory.preference", memory());
    const pending = await service.mutate(command("delete", { actor: "agent" }));
    if (pending.status !== "approval_required") throw new Error("Expected pending approval");

    await expect(service.deny(pending.approval_id)).resolves.toEqual({ denied: true });
    expect(approvals.values.has(pending.approval_id)).toBe(false);
    expect(audits.events.at(-1)).toMatchObject({
      actor: "human",
      previous_digest: expect.stringMatching(/^[a-f0-9]{64}$/u),
      result: "denied",
      resulting_digest: expect.stringMatching(/^[a-f0-9]{64}$/u),
    });
  });

  test("rejects expired, digest-tampered, and mismatched approval identities", async () => {
    records.values.set("memory.preference", memory());
    const expired = await service.mutate(command("delete", { actor: "agent" }));
    if (expired.status !== "approval_required") throw new Error("Expected pending approval");
    now = LATER;
    await expect(service.approve(expired.approval_id)).rejects.toMatchObject({ code: "approval_error" });
    expect(records.values.has("memory.preference")).toBe(true);

    now = AT;
    const tampered = await service.mutate(command("delete", { actor: "agent" }));
    if (tampered.status !== "approval_required") throw new Error("Expected pending approval");
    const value = approvals.values.get(tampered.approval_id);
    if (value === undefined) throw new Error("Missing approval");
    approvals.values.set(tampered.approval_id, { ...value, command_digest: "f".repeat(64) });
    await expect(service.approve(tampered.approval_id)).rejects.toMatchObject({ code: "approval_error" });

    approvals.values.set(tampered.approval_id, { ...value, approval_id: "approval.wrong" });
    await expect(service.approve(tampered.approval_id)).rejects.toMatchObject({ code: "approval_error" });
  });

  test("keeps a stale approved candidate and returns a conflict without materializing", async () => {
    records.values.set("memory.preference", memory());
    const pending = await service.mutate(command("delete", { actor: "agent" }));
    if (pending.status !== "approval_required") throw new Error("Expected pending approval");
    records.values.set("memory.preference", memory({ content: "Concurrent update.", revision: 1 }));
    records.calls.length = 0;

    const result = await service.approve(pending.approval_id);

    expect(result).toEqual({ current: memory({ content: "Concurrent update.", revision: 1 }), schema_version: 1, status: "conflict" });
    expect(approvals.values.has(pending.approval_id)).toBe(true);
    expect(records.calls).toEqual(["audit:conflict"]);
  });

  test("keeps an old approval stale after a failed delete is compensated", async () => {
    records.values.set("memory.preference", memory());
    const pending = await service.mutate(command("delete", { actor: "agent" }));
    if (pending.status !== "approval_required") throw new Error("Expected pending approval");
    materialization.fail = true;

    await expect(service.mutate(command("delete"))).rejects.toMatchObject({ code: "storage_error" });
    expect(records.values.get("memory.preference")).toMatchObject({ revision: 1, status: "disabled" });

    materialization.fail = false;
    records.calls.length = 0;
    await expect(service.approve(pending.approval_id)).resolves.toMatchObject({ status: "conflict" });
    expect(approvals.values.has(pending.approval_id)).toBe(true);
    expect(records.calls).toEqual(["audit:conflict"]);
  });
});

describe("LibraryManagementService records and effects", () => {
  test("retains an invalid Skill as invalid and does not activate it", async () => {
    skills.issues = ["unknown-tool"];

    const result = await service.mutate(command("upsert", {
      record: skill(),
      record_id: "skill.library-notes",
    }));

    expect(result).toEqual({
      issues: ["unknown-tool"],
      record: skill({ status: "invalid", validation_issues: ["unknown-tool"] }),
      schema_version: 1,
      status: "invalid",
    });
    expect(records.values.get("skill.library-notes")).toMatchObject({ status: "invalid" });
    expect(skills.activations).toHaveLength(0);
    expect(audits.events.at(-1)).toMatchObject({ result: "invalid" });
  });

  test("merges packaged records with local edit, disable, and restore projections", async () => {
    const packaged = packagedCollection();
    catalog.values.set(packaged.id, packaged);
    await expect(service.get(packaged.id)).resolves.toEqual(packaged);

    const edit = packagedCollection({
      description: "Locally edited.",
      origin: "human-created",
    });
    const edited = await service.mutate(command("upsert", {
      expected_revision: 0,
      record: edit,
      record_id: packaged.id,
    }));
    expect(edited).toMatchObject({
      record: {
        description: "Locally edited.",
        origin: "human-created",
        packaged_ref: { id: packaged.id, version: "1.0.0" },
        revision: 0,
      },
      status: "applied",
    });
    expect(materialization.previous[0]).toEqual(packaged);
    expect(records.writes.every((record) => record.origin !== "packaged")).toBe(true);

    const revertedEdit = await service.mutate(command("restore", {
      expected_revision: 0,
      record_id: packaged.id,
    }));
    expect(revertedEdit).toEqual({ record: packaged, schema_version: 1, status: "applied" });
    expect(records.values.has(packaged.id)).toBe(false);

    const disabled = await service.mutate(command("disable", {
      expected_revision: 0,
      record_id: packaged.id,
    }));
    expect(disabled).toMatchObject({
      record: {
        origin: "human-created",
        packaged_ref: { id: packaged.id, version: "1.0.0" },
        revision: 0,
        status: "disabled",
      },
    });

    const restored = await service.mutate(command("restore", {
      expected_revision: 0,
      record_id: packaged.id,
    }));
    expect(restored).toEqual({ record: packaged, schema_version: 1, status: "applied" });
    expect(records.values.has(packaged.id)).toBe(false);
    await expect(service.list()).resolves.toEqual([packaged]);
  });

  test("activates a valid Skill only after human approval", async () => {
    records.values.set("skill.library-notes", skill());
    const pending = await service.mutate(command("activate", {
      actor: "agent",
      record_id: "skill.library-notes",
    }));
    if (pending.status !== "approval_required") throw new Error("Expected pending approval");

    const result = await service.approve(pending.approval_id);

    expect(result).toMatchObject({ record: { revision: 1, status: "active" }, status: "applied" });
    expect(skills.activations).toEqual([[expect.objectContaining({ id: "skill.library-notes", status: "active" })]]);
  });

  test("restores a packaged active Skill into the prospective activation set", async () => {
    const packaged = skill({ origin: "packaged", status: "active" });
    const local = skill({
      origin: "human-created",
      packaged_ref: {
        id: packaged.id,
        version: packaged.definition.kind === "manifest-v1"
          ? packaged.definition.manifest.version
          : packaged.definition.bundle.manifest.version,
      },
      status: "disabled",
    });
    catalog.values.set(packaged.id, packaged);
    records.values.set(local.id, local);

    const result = await service.mutate(command("restore", {
      expected_revision: 0,
      record_id: packaged.id,
    }));

    expect(result).toMatchObject({ record: { origin: "packaged", status: "active" }, status: "applied" });
    expect(skills.activations).toEqual([[
      expect.objectContaining({ id: packaged.id, origin: "packaged", status: "active" }),
    ]]);
  });

  test("compensates a materialization failure with a disabled revision and throws a closed error", async () => {
    records.values.set("memory.preference", memory());
    materialization.fail = true;

    let caught: unknown;
    try {
      await service.mutate(command("upsert", {
        expected_revision: 0,
        record: memory({ content: "Would be active." }),
      }));
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(LibraryServiceError);
    expect(caught).toMatchObject({ code: "storage_error", message: "Library service operation failed" });
    expect(String(caught)).not.toContain("raw materializer detail");
    expect(records.values.get("memory.preference")).toMatchObject({ revision: 2, status: "disabled" });
    expect(audits.events.at(-1)).toMatchObject({ result: "materialization-failed" });
    expect(records.calls).toEqual([
      "commit:memory.preference:1:0",
      "apply:memory.preference:1:active",
      "commit:memory.preference:2:1",
      "audit:materialization-failed",
    ]);
  });
});
