import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResourceMutationContext, ResourceResult } from "@onepix/application";
import { FileResourceCatalog, FileResourceOwnerRepository } from "../../persistence/src/resource-owner-store.js";
import { describeResource } from "../src/resource-descriptor.js";
import { FileResourceIntentAdmissionStore } from "../../persistence/src/resource-admission-store.js";
import { FileResourceAttachmentStore } from "../../persistence/src/resource-attachment-store.js";
import { FileKnowledgeProjectionStore } from "../../persistence/src/knowledge-projection-store.js";
import { canonicalAgentJson } from "../../persistence/src/agent-record-file.js";
import { KnowledgeResourceOwner, knowledgeResourceBodySchema, knowledgeReviewSubject, type KnowledgeHumanReviewPort, type KnowledgeResourceBody } from "../src/knowledge-owner.js";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(path => rm(path, {
    recursive: true,
    force: true
  })));
});
const scope = {
  kind: "global"
} as const;
const collection = {
  id: "knowledge.cinema",
  kind: "knowledge",
  scope
} as const;
const document = {
  ...collection,
  id: "knowledge.camera"
};
const fields = {
  name: "Camera notes",
  summary: "Research for camera movement",
  applicability: {
    stages: [],
    tags: ["cinema"],
    languages: [],
    condition: "Visual research"
  }
};
const context = (id: string): ResourceMutationContext => ({
  actor: "agent",
  task_scope: scope,
  allow_global: true, allow_global_write: true,
  timestamp: "2026-09-07T01:00:00Z",
  operation_id: `resource_operation_${id}`
});
function value<T>(result: ResourceResult<T>): T {
  expect(result.status, JSON.stringify(result)).toBe("ok");
  if (result.status !== "ok") throw new Error(JSON.stringify(result.error));
  return result.value;
}
async function setup(sourceText?: string) {
  const root = await mkdtemp(join(tmpdir(), "onepix-knowledge-owner-"));
  roots.push(root);
  const files = new FileResourceAttachmentStore({
    root,
    isSystemId: () => false
  });
  const create = (beforeManifest?: () => Promise<void>, humanReviews?: KnowledgeHumanReviewPort) => new KnowledgeResourceOwner({
    ...(humanReviews ? {
      humanReviews
    } : {}),
    repository: new FileResourceOwnerRepository({
      root,
      kind: "knowledge",
      body: knowledgeResourceBodySchema,
      isSystemId: () => false
    }),
    admissions: new FileResourceIntentAdmissionStore({
      root,
      kind: "knowledge",
      body: knowledgeResourceBodySchema,
      isSystemId: () => false
    }),
    digests: {
      digest: async input => createHash("sha256").update(canonicalAgentJson(input)).digest("hex")
    },
    isSystemId: () => false,
    files,
    projections: new FileKnowledgeProjectionStore({
      root,
      files,
      ...(beforeManifest ? {
        hooks: {
          beforeManifest
        }
      } : {})
    })
  });
  value(await create().mutate(context("collection"), {
    schema_version: 1,
    action: "create",
    identity: collection,
    fields,
    body: {
      schema_version: 1,
      subtype: "collection",
      description: "Camera research"
    },
    reason: "Organize research"
  }));
  const collectionRef = value(await create().get(context("read"), collection))!.content.metadata.ref;
  const content = sourceText ?? "Camera movement directs attention.\n\nA camera dolly follows the subject.\n\nLighting changes mood.";
  const file = value(await files.put(context("file"), document, {
    media_type: "text/markdown",
    bytes: new TextEncoder().encode(content)
  }));
  const body: KnowledgeResourceBody = {
    schema_version: 1,
    subtype: "document",
    collection: collectionRef,
    source: {
      origin: {
        kind: "url",
        url: "https://example.org/camera"
      },
      snapshot: file,
      captured_at: context("read").timestamp,
      attribution: "Camera notes",
      usage: {
        state: "unknown"
      }
    },
    interpretation: "source_material",
    evidence: {
      authority: {
        level: "unassessed",
        rationale: ""
      },
      inference: null,
      assessments: [],
      human_reviews: []
    },
    sections: [{
      id: "movement",
      title: "Camera movement",
      format: "markdown",
      content: file
    }]
  };
  const input = {
    schema_version: 1,
    action: "create",
    identity: document,
    fields,
    body,
    reason: "Keep cited research for future videos"
  };
  return {
    root,
    create,
    files,
    body,
    input,
    content,
    collectionRef
  };
}
describe("knowledge source ownership and real revision-keyed indexing", () => {
  it("searches the real file projection using an exact public native command in a technical query", async () => {
    const fixture = await setup("Knowledge section retrieval preserves the original source text and citation."), owner = fixture.create();
    if (fixture.body.subtype !== "document") throw new Error("Expected original document fixture");
    const sourceDigest = fixture.body.source.snapshot.digest;
    value(await owner.mutate(context("technical_document"), fixture.input));
    for (const action of ["validate", "rebuild_projection"] as const) {
      const current = value(await owner.get(context("read"), document))!;
      value(await owner.mutate(context(`technical_${action}`), {
        schema_version: 1, action, identity: document, expected_revision: 0,
        expected_state_revision: current.state.state_revision, reason: "Prepare original technical knowledge",
      }));
    }
    const current = value(await owner.get(context("read"), document))!, ref = current.content.metadata.ref;
    expect(current.state.status.projection).toMatchObject({ state: "ready", ref });
    for (const query of ["resources.knowledge.read-section", "Use resources.knowledge.read-section to retrieve an original section"]) {
      const page = value(await owner.search(context("technical_search"), ref, { query, limit: 8 }));
      expect(page).toMatchObject({ indexed: true, ref, total_count: 1, items: [{
        text: fixture.content, citation: { resource_ref: ref, section_id: "movement", source_digest: sourceDigest },
      }] });
    }
    expect(value(await owner.readSection(context("read"), ref, "movement", { offset: 0, limit: 65_536 })).text).toBe(fixture.content);
    expect(value(await owner.history(context("read"), document, { limit: 8 })).items).toEqual([ref]);
  });
  it("paginates knowledge collections and exact collection documents independently before applying cursors", async () => {
    const fixture = await setup();
    const owner = fixture.create();
    value(await owner.mutate(context("document"), fixture.input));
    const other = { ...collection, id: "knowledge.other" };
    value(await owner.mutate(context("other"), { schema_version: 1, action: "create", identity: other, fields: { ...fields, name: "Other collection" }, body: { schema_version: 1, subtype: "collection", description: "Other" }, reason: "Organize other sources" }));
    let reads = 0;
    const catalog = new FileResourceCatalog({ root: fixture.root, describe: describeResource, readKnowledge: async (access, ref) => { reads++; return value(await owner.readRevision(access, ref))!.body; } });
    const query = { scope, kinds: ["knowledge"] as const, query: "", lifecycle: "live" as const, defaults_only: false, limit: 1 };
    const first = value(await catalog.list(context("list"), { ...query, kinds: [...query.kinds], knowledge_subtype: "collection" }));
    expect(first.total_count).toBe(2);
    expect(first.items.map(item => item.ref.id)).toEqual(["knowledge.cinema"]);
    const second = value(await catalog.list(context("list"), { ...query, kinds: [...query.kinds], knowledge_subtype: "collection", cursor: first.next_cursor! }));
    expect(second.items.map(item => item.ref.id)).toEqual(["knowledge.other"]);
    const documents = value(await catalog.list(context("list"), { ...query, kinds: [...query.kinds], knowledge_subtype: "document", knowledge_collection: collection }));
    expect(documents.total_count).toBe(1);
    expect(documents.items.map(item => item.ref.id)).toEqual(["knowledge.camera"]);
    expect(value(await catalog.list(context("list"), { ...query, kinds: [...query.kinds], knowledge_subtype: "document", knowledge_collection: other })).items).toEqual([]);
    expect((await catalog.list(context("list"), { ...query, kinds: [...query.kinds], knowledge_subtype: "document", knowledge_collection: collection, cursor: first.next_cursor! })).status).toBe("error");
    expect(reads).toBe(3);
    const projectScope = { kind: "project" as const, project_id: `project_${"a".repeat(26)}` };
    const projectAccess = { ...context("project-list"), task_scope: projectScope };
    const projectCollection = { ...collection, scope: projectScope };
    value(await owner.mutate({ ...projectAccess, operation_id: "resource_operation_project_collection" }, { schema_version: 1, action: "create", identity: projectCollection, fields, body: { schema_version: 1, subtype: "collection", description: "Private project research" }, reason: "Organize project sources" }));
    const projectRef = value(await owner.get(projectAccess, projectCollection))!.content.metadata.ref;
    const projectDocument = { ...document, scope: projectScope };
    const projectFile = value(await fixture.files.put(projectAccess, projectDocument, { media_type: "text/plain", bytes: new TextEncoder().encode("Project research") }));
    value(await owner.mutate({ ...projectAccess, operation_id: "resource_operation_project_document" }, { ...fixture.input, identity: projectDocument, body: { ...fixture.body, collection: projectRef, source: { ...fixture.body.source, snapshot: projectFile }, sections: fixture.body.sections.map(section => ({ ...section, content: projectFile })) } }));
    const projectDocuments = value(await catalog.list(projectAccess, { ...query, kinds: [...query.kinds], scope: projectScope, knowledge_subtype: "document", knowledge_collection: projectCollection }));
    expect(projectDocuments.items.map(item => item.ref.scope)).toEqual([projectScope]);
    const globalDocuments = value(await catalog.list(projectAccess, { ...query, kinds: [...query.kinds], scope: projectScope, knowledge_subtype: "document", knowledge_collection: collection }));
    expect(globalDocuments.items.map(item => item.ref.scope)).toEqual([scope]);
    expect(await catalog.list(context("private-denied"), { ...query, kinds: [...query.kinds], knowledge_subtype: "document", knowledge_collection: projectCollection })).toMatchObject({ status: "error", error: { code: "scope_denied" } });
  });
  it("keeps source readable after indexing failure and rebuilds without creating another content version", async () => {
    const fixture = await setup();
    value(await fixture.create().mutate(context("document"), fixture.input));
    value(await fixture.create().mutate(context("validate"), {
      schema_version: 1,
      action: "validate",
      identity: document,
      expected_revision: 0,
      expected_state_revision: 0,
      reason: "Verify source and collection"
    }));
    let current = value(await fixture.create().get(context("read"), document))!;
    expect(current.state.status).toMatchObject({
      validation: {
        state: "passed"
      },
      projection: {
        state: "pending"
      },
      effective_ref: null
    });
    const original = current.content.metadata.ref;
    const failedIntent = {
      schema_version: 1,
      action: "rebuild_projection",
      identity: document,
      expected_revision: 0,
      expected_state_revision: current.state.state_revision,
      reason: "Build a cited search index"
    };
    const failed = value(await fixture.create(async () => {
      throw new Error("disk interrupted");
    }).mutate(context("index_failure"), failedIntent));
    expect(failed.completion_receipt?.result).toMatchObject({
      saved: true,
      projection: "failed",
      enabled: false
    });
    expect(value(await fixture.create().readSection(context("read"), original, "movement", {
      offset: 0,
      limit: 65_536
    })).text).toBe(fixture.content);
    expect(value(await fixture.create().search(context("search"), original, {
      query: "camera",
      limit: 1
    }))).toMatchObject({
      indexed: false,
      items: []
    });
    current = value(await fixture.create().get(context("read"), document))!;
    const retry = {
      ...failedIntent,
      expected_state_revision: current.state.state_revision
    };
    const indexed = value(await fixture.create().mutate(context("index_retry"), retry));
    expect(indexed.completion_receipt?.result).toMatchObject({
      projection: "ready",
      enabled: true
    });
    current = value(await fixture.create().get(context("read"), document))!;
    expect(current.content.metadata.ref).toEqual(original);
    const first = value(await fixture.create().search(context("search"), original, {
      query: "camera",
      limit: 1
    }));
    expect(first).toMatchObject({
      indexed: true,
      total_count: 2,
      items: [{
        citation: {
          resource_ref: original,
          section_id: "movement",
          source_digest: fixture.body.subtype === "document" ? fixture.body.source.snapshot.digest : "",
          interpretation: "source_material",
          usage: {
            state: "unknown"
          }
        }
      }]
    });
    expect(first.next_cursor).toBeDefined();
    const second = value(await fixture.create().search(context("search"), original, {
      query: "camera",
      limit: 1,
      cursor: first.next_cursor!
    }));
    expect(second.items).toHaveLength(1);
    expect(second.items[0]?.citation.chunk_id).not.toBe(first.items[0]?.citation.chunk_id);
    expect(second.next_cursor).toBeUndefined();
    expect(value(await fixture.create().mutate(context("index_retry"), retry))).toEqual(indexed);
    expect(value(await fixture.create().history(context("read"), document, {
      limit: 64
    })).items).toEqual([original]);
  });
  it("does not cascade collection trash and rejects a document used as a collection", async () => {
    const fixture = await setup();
    value(await fixture.create().mutate(context("document"), fixture.input));
    expect(await fixture.create().mutate(context("remove_collection"), {
      schema_version: 1,
      action: "trash",
      identity: collection,
      expected_revision: 0,
      expected_state_revision: 0,
      reason: "Remove the collection"
    })).toMatchObject({
      status: "error",
      error: {
        code: "dependency_conflict"
      }
    });
    const docRef = value(await fixture.create().get(context("read"), document))!.content.metadata.ref;
    expect(value(await fixture.create().readSection(context("read"), docRef, "movement", {
      offset: 0,
      limit: 65_536
    })).text).toBe(fixture.content);
    if (fixture.body.subtype !== "document") throw new Error("Expected document fixture");
    expect(await fixture.create().mutate(context("wrong_collection"), {
      ...fixture.input,
      action: "update",
      expected_revision: 0,
      body: {
        ...fixture.body,
        collection: docRef
      }
    })).toMatchObject({
      status: "error",
      error: {
        code: "validation_failed"
      }
    });
  });
  it("supports document defaults, independent cloned files, trash and exact content restoration", async () => {
    const fixture = await setup();
    const owner = fixture.create();
    value(await owner.mutate(context("create"), fixture.input));
    const lifecycle = async (action: string, id: string, extra: Record<string, unknown> = {}) => {
      const current = value(await owner.get(context("read"), document))!;
      return value(await owner.mutate(context(id), {
        schema_version: 1,
        action,
        identity: document,
        expected_revision: current.state.ref.revision,
        expected_state_revision: current.state.state_revision,
        reason: "Maintain research content",
        ...extra
      }));
    };
    await lifecycle("validate", "validate");
    await lifecycle("rebuild_projection", "index");
    const original = value(await owner.get(context("read"), document))!.content.metadata.ref;
    const slot = {
      scope,
      kind: "knowledge",
      purpose: "research"
    } as const;
    value(await owner.mutate(context("default"), {
      schema_version: 1,
      action: "set_default",
      change: {
        slot,
        expected_revision: null,
        target: original
      },
      reason: "Use this research by default"
    }));
    const copyIdentity = {
      ...document,
      id: "knowledge.camera-copy"
    };
    value(await owner.mutate(context("clone"), {
      schema_version: 1,
      action: "clone",
      identity: copyIdentity,
      source: original,
      reason: "Create an independent research variant"
    }));
    const copy = value(await owner.get(context("read"), copyIdentity))!;
    expect(copy.content.metadata.derived_from).toEqual(original);
    if (copy.content.body.subtype !== "document") throw new Error("Expected copied document");
    expect(copy.content.body.source.snapshot.owner).toEqual(copyIdentity);
    expect(copy.content.body.sections[0]?.content.owner).toEqual(copyIdentity);
    value(await owner.mutate(context("update"), {
      ...fixture.input,
      action: "update",
      expected_revision: 0,
      fields: {
        ...fields,
        summary: "Revised organization"
      }
    }));
    const current = value(await owner.get(context("read"), document))!;
    expect(current.state.status.effective_ref).toEqual(original);
    const trash = {
      schema_version: 1,
      action: "trash",
      identity: document,
      expected_revision: 1,
      expected_state_revision: current.state.state_revision,
      reason: "Remove the default research"
    };
    expect(await owner.mutate(context("trash_blocked"), trash)).toMatchObject({
      status: "error",
      error: {
        code: "dependency_conflict"
      }
    });
    value(await owner.mutate(context("trash"), {
      ...trash,
      default_changes: [{
        slot,
        expected_revision: 0,
        target: null
      }]
    }));
    expect(value(await owner.readSection(context("read"), original, "movement", {
      offset: 0,
      limit: 65_536
    })).text).toBe(fixture.content);
    expect(value(await owner.readSection(context("read"), copy.content.metadata.ref, "movement", {
      offset: 0,
      limit: 65_536
    })).text).toBe(fixture.content);
    await lifecycle("restore", "restore");
    await lifecycle("restore_content_version", "restore_original_content", {
      source: original
    });
    await lifecycle("validate", "validate_restored");
    const indexed = await lifecycle("rebuild_projection", "index_restored");
    expect(indexed.completion_receipt?.result).toMatchObject({
      projection: "ready",
      enabled: false
    });
    const enabled = await lifecycle("set_enabled", "enable_restored", {
      enabled: true
    });
    expect(enabled.receipt.result).toMatchObject({
      enabled: true
    });
    expect(value(await owner.history(context("read"), document, {
      limit: 64
    })).items.map(ref => ref.revision)).toEqual([0, 1, 2]);
  });
  it("does not publish another project's private source path into a global document", async () => {
    const fixture = await setup();
    if (fixture.body.subtype !== "document") throw new Error("Expected document fixture");
    const project = {
      kind: "project",
      project_id: `project_${"a".repeat(26)}`
    } as const;
    const input = {
      ...fixture.input,
      body: {
        ...fixture.body,
        source: {
          ...fixture.body.source,
          origin: {
            kind: "file",
            scope: project,
            relative_path: "private/interview.txt"
          }
        }
      }
    };
    expect(await fixture.create().mutate({
      ...context("private_source"),
      task_scope: project
    }, input)).toMatchObject({
      status: "error",
      error: {
        code: "scope_denied"
      }
    });
    expect(value(await fixture.create().get(context("read"), document))).toBeUndefined();
  });
  it("rejects a project-to-global clone before copying any private reference bytes", async () => {
    const fixture = await setup();
    if (fixture.body.subtype !== "document") throw new Error("Expected document fixture");
    const project = {
      kind: "project",
      project_id: `project_${"b".repeat(26)}`
    } as const;
    const privateIdentity = {
      ...document,
      scope: project
    };
    const access = {
      ...context("private_document"),
      task_scope: project
    };
    const file = value(await fixture.files.put(access, privateIdentity, {
      media_type: "text/markdown",
      bytes: new TextEncoder().encode(fixture.content)
    }));
    const privateBody = {
      ...fixture.body,
      source: {
        ...fixture.body.source,
        snapshot: file
      },
      sections: [{
        ...fixture.body.sections[0]!,
        content: file
      }]
    };
    value(await fixture.create().mutate(access, {
      ...fixture.input,
      identity: privateIdentity,
      body: privateBody
    }));
    const original = value(await fixture.create().get(access, privateIdentity))!.content.metadata.ref;
    const copying = vi.spyOn(fixture.files, "put");
    expect(await fixture.create().mutate({
      ...access,
      operation_id: "resource_operation_cross_scope_clone"
    }, {
      schema_version: 1,
      action: "clone",
      identity: {
        ...document,
        id: "knowledge.global-copy"
      },
      source: original,
      reason: "Try to copy private content into global resources"
    })).toMatchObject({
      status: "error",
      error: {
        code: "scope_denied"
      }
    });
    expect(copying).not.toHaveBeenCalled();
    expect(value(await fixture.create().readSection(access, original, "movement", {
      offset: 0,
      limit: 65_536
    })).text).toBe(fixture.content);
  });
  it("previews a whole Chinese source across truthful UTF-8 byte pages", async () => {
    const fixture = await setup("镜头语言与运镜节奏。".repeat(4_000));
    value(await fixture.create().mutate(context("source"), fixture.input));
    const ref = value(await fixture.create().get(context("read"), document))!.content.metadata.ref;
    let offset = 0;
    let text = "";
    do {
      const page = value(await fixture.create().readSection(context("read"), ref, "movement", {
        offset,
        limit: 65_536
      }));
      expect(page.offset).toBe(offset);
      text += page.text;
      if (page.next_offset === undefined) break;
      expect(page.next_offset).toBeGreaterThan(offset);
      offset = page.next_offset;
    } while (true);
    expect(text).toBe(fixture.content);
    expect(await fixture.create().readSection(context("read"), ref, "movement", {
      offset: 1,
      limit: 64
    })).toMatchObject({
      status: "error",
      error: {
        code: "validation_failed"
      }
    });
  });
  it("rejects corrupted index citations while retaining the original readable source", async () => {
    const fixture = await setup();
    const owner = fixture.create();
    value(await owner.mutate(context("create"), fixture.input));
    for (const action of ["validate", "rebuild_projection"]) {
      const current = value(await owner.get(context("read"), document))!;
      value(await owner.mutate(context(action), {
        schema_version: 1,
        action,
        identity: document,
        expected_revision: 0,
        expected_state_revision: current.state.state_revision,
        reason: "Prepare cited research"
      }));
    }
    const ref = value(await owner.get(context("read"), document))!.content.metadata.ref;
    const page = value(await owner.search(context("search"), ref, {
      query: "camera",
      limit: 1
    }));
    expect(await owner.search(context("search"), ref, {
      query: "lighting",
      limit: 1,
      cursor: page.next_cursor!
    })).toMatchObject({
      status: "error",
      error: {
        code: "cursor_invalid"
      }
    });
    const directory = join(fixture.root, "resource-knowledge-index-v1");
    let changed = false;
    for (const file of await readdir(directory)) {
      if (!file.endsWith(".json")) continue;
      const path = join(directory, file);
      const stored = JSON.parse(await readFile(path, "utf8"));
      if (typeof stored.record?.text !== "string") continue;
      stored.record.text = "Forged camera research";
      await writeFile(path, JSON.stringify(stored));
      changed = true;
      break;
    }
    expect(changed).toBe(true);
    expect(await fixture.create().search(context("search"), ref, {
      query: "camera",
      limit: 64
    })).toMatchObject({
      status: "error",
      error: {
        code: "recovery_required"
      }
    });
    expect(value(await fixture.create().readSection(context("read"), ref, "movement", {
      offset: 0,
      limit: 65_536
    })).text).toBe(fixture.content);
  });
  it("detaches the exact search reference before storage awaits", async () => {
    const test = await setup();
    const owner = test.create();
    value(await owner.mutate(context("save"), test.input));
    value(await owner.mutate(context("validate"), {
      schema_version: 1,
      action: "validate",
      identity: document,
      expected_revision: 0,
      expected_state_revision: 0,
      reason: "Verify the saved research"
    }));
    value(await owner.mutate(context("index"), {
      schema_version: 1,
      action: "rebuild_projection",
      identity: document,
      expected_revision: 0,
      expected_state_revision: 2,
      reason: "Build the exact revision index"
    }));
    const ref = structuredClone(value(await owner.get(context("read"), document))!.state.ref);
    const pending = owner.search(context("read"), ref, {
      query: "Camera",
      limit: 2
    });
    ref.id = "knowledge.changed";
    const page = value(await pending);
    expect(page.indexed).toBe(true);
    expect(page.ref.id).toBe(document.id);
    expect(page.items.length).toBeGreaterThan(0);
  });
  it("restores the last usable knowledge index after a failed candidate is disabled and enabled across reconstruction", async () => {
    const test = await setup();
    value(await test.create().mutate(context("save"), test.input));
    const act = async (action: "validate" | "rebuild_projection", name: string, owner = test.create()) => {
      const current = value(await owner.get(context("read"), document))!;
      return owner.mutate(context(name), {
        schema_version: 1,
        action,
        identity: document,
        expected_revision: current.state.ref.revision,
        expected_state_revision: current.state.state_revision,
        reason: "Prepare this exact document version"
      });
    };
    value(await act("validate", "validate"));
    value(await act("rebuild_projection", "index"));
    const original = value(await test.create().get(context("read"), document))!.state.ref;
    value(await test.create().mutate(context("candidate"), {
      ...test.input,
      action: "update",
      expected_revision: 0,
      fields: {
        ...fields,
        summary: "A newer diagnostic candidate"
      }
    }));
    value(await act("validate", "validate_candidate"));
    value(await act("rebuild_projection", "failed_index", test.create(async () => {
      throw Error("Index publication interrupted");
    })));
    for (const enabled of [false, true]) {
      const current = value(await test.create().get(context("read"), document))!;
      value(await test.create().mutate(context(enabled ? "enable" : "disable"), {
        schema_version: 1,
        action: "set_enabled",
        identity: document,
        expected_revision: 1,
        expected_state_revision: current.state.state_revision,
        enabled,
        reason: "Change only whether the ready document is used"
      }));
    }
    expect(value(await test.create().get(context("read"), document))?.state.status.effective_ref).toEqual(original);
    expect(value(await test.create().search(context("read"), original, {
      query: "Camera",
      limit: 2
    })).indexed).toBe(true);
  });
});
describe("knowledge evidence distinguishes source integrity from factual assessment", () => {
  it("requires an explicit inference basis and rejects a model-written verified flag", async () => {
    const fixture = await setup();
    expect(knowledgeResourceBodySchema.safeParse(fixture.body).success).toBe(true);
    expect(knowledgeResourceBodySchema.safeParse({
      ...fixture.body,
      interpretation: "inference"
    }).success).toBe(false);
    expect(knowledgeResourceBodySchema.safeParse({
      ...fixture.body,
      evidence: {
        ...fixture.body.evidence,
        verified: true
      }
    }).success).toBe(false);
    value(await fixture.create().mutate(context("unverified_source"), fixture.input));
    for (const action of ["validate", "rebuild_projection"]) {
      const current = value(await fixture.create().get(context("read"), document))!;
      value(await fixture.create().mutate(context(action), {
        schema_version: 1,
        action,
        identity: document,
        expected_revision: 0,
        expected_state_revision: current.state.state_revision,
        reason: "Check source integrity and index it"
      }));
    }
    const current = value(await fixture.create().get(context("read"), document))!;
    expect(current.state.status.validation.state).toBe("passed");
    const page = value(await fixture.create().search(context("search"), current.content.metadata.ref, {
      query: "camera",
      limit: 1
    }));
    expect(page.items[0]?.citation.evidence).toEqual(fixture.body.evidence);
    expect(page.items[0]?.citation.evidence.human_reviews).toEqual([]);
  });
  it("preserves exact cited inference basis through clone, version history and search", async () => {
    const fixture = await setup();
    value(await fixture.create().mutate(context("original"), fixture.input));
    const original = value(await fixture.create().get(context("read"), document))!.content.metadata.ref;
    const quote = "Camera movement directs attention.";
    const source = {
      kind: "knowledge_section",
      ref: original,
      section_id: "movement",
      content_digest: fixture.body.sections[0]!.content.digest,
      offset: 0,
      byte_length: new TextEncoder().encode(quote).length,
      quote
    };
    const inferred = {
      ...fixture.body,
      interpretation: "inference",
      evidence: {
        authority: {
          level: "secondary",
          rationale: "A working interpretation of camera notes"
        },
        inference: {
          rationale: "Movement can emphasize the main subject",
          sources: [source]
        },
        assessments: [{
          id: "attention",
          claim: "Movement can focus attention",
          conclusion: "supported",
          rationale: "The source explicitly describes directing attention",
          sources: [source]
        }],
        human_reviews: []
      }
    };
    value(await fixture.create().mutate(context("inference"), {
      ...fixture.input,
      action: "update",
      expected_revision: 0,
      body: inferred
    }));
    const revision = value(await fixture.create().get(context("read"), document))!;
    expect(revision.content.metadata.dependencies).toEqual([fixture.collectionRef, original]);
    const clone = {
      ...document,
      id: "knowledge.inferred-copy"
    };
    value(await fixture.create().mutate(context("clone_evidence"), {
      schema_version: 1,
      action: "clone",
      identity: clone,
      source: revision.content.metadata.ref,
      reason: "Reuse a cited inference"
    }));
    for (const action of ["validate", "rebuild_projection"]) {
      const current = value(await fixture.create().get(context("read"), clone))!;
      value(await fixture.create().mutate(context(`clone_${action}`), {
        schema_version: 1,
        action,
        identity: clone,
        expected_revision: 0,
        expected_state_revision: current.state.state_revision,
        reason: "Verify exact evidence and index"
      }));
    }
    const cloned = value(await fixture.create().get(context("read"), clone))!;
    expect(cloned.state.status.effective_ref).toEqual(cloned.content.metadata.ref);
    const page = value(await fixture.create().search(context("search"), cloned.content.metadata.ref, {
      query: "camera",
      limit: 1
    }));
    expect(page.items[0]?.citation).toMatchObject({
      interpretation: "inference",
      evidence: inferred.evidence
    });
    expect(value(await fixture.create().readRevision(context("read"), original))?.body).toEqual(fixture.body);
    expect(value(await fixture.create().readRevision(context("read"), revision.content.metadata.ref))?.body).toEqual(inferred);
  });
  it("keeps a fabricated source quote saved but invalid and out of search results", async () => {
    const fixture = await setup();
    const quote = "Camera movement proves this event happened.";
    const source = {
      kind: "source_excerpt",
      content_digest: fixture.body.source.snapshot.digest,
      offset: 0,
      byte_length: new TextEncoder().encode(quote).length,
      quote
    };
    const bad = {
      ...fixture.body,
      interpretation: "inference",
      evidence: {
        ...fixture.body.evidence,
        inference: {
          rationale: "An unsupported conclusion",
          sources: [source]
        }
      }
    };
    value(await fixture.create().mutate(context("bad_basis"), {
      ...fixture.input,
      body: bad
    }));
    for (const action of ["validate", "rebuild_projection"]) {
      const current = value(await fixture.create().get(context("read"), document))!;
      const result = await fixture.create().mutate(context(action), {
        schema_version: 1,
        action,
        identity: document,
        expected_revision: 0,
        expected_state_revision: current.state.state_revision,
        reason: "Check evidence"
      });
      if (action === "validate") value(result);else expect(result).toMatchObject({
        status: "error",
        error: {
          code: "validation_failed"
        }
      });
    }
    const current = value(await fixture.create().get(context("read"), document))!;
    expect(current.state.status.validation.state).toBe("failed");
    expect(current.state.status.effective_ref).toBeNull();
    expect(value(await fixture.create().search(context("search"), current.content.metadata.ref, {
      query: "camera",
      limit: 1
    }))).toMatchObject({
      indexed: false,
      items: []
    });
    expect(value(await fixture.create().readSection(context("read"), current.content.metadata.ref, "movement", {
      offset: 0,
      limit: 65536
    })).text).toBe(fixture.content);
  });
});
async function reviewedFixture() {
  const fixture = await setup();
  const quote = "Camera movement directs attention.";
  const source = {
    kind: "source_excerpt" as const,
    content_digest: fixture.body.source.snapshot.digest,
    offset: 0,
    byte_length: new TextEncoder().encode(quote).length,
    quote
  };
  const body = structuredClone(fixture.body);
  body.evidence.assessments = [{
    id: "attention",
    claim: quote,
    conclusion: "supported",
    rationale: "The source states this claim",
    sources: [source]
  }];
  const subject_digest = createHash("sha256").update(canonicalAgentJson(knowledgeReviewSubject(body, "attention"))).digest("hex");
  const review = {
    assessment_id: "attention",
    task_id: "task_00000000000000000000000000",
    event_id: "user-review",
    digest: "e".repeat(64),
    scope,
    subject_digest,
    conclusion: "supported" as const
  };
  body.evidence.human_reviews = [review];
  const original = {
    speaker: "user" as const,
    task_id: review.task_id,
    event_id: review.event_id,
    digest: review.digest,
    scope,
    subject_digest,
    conclusion: review.conclusion
  };
  return {
    ...fixture,
    body,
    review,
    original
  };
}
it("binds human review to an original user event and exact material, preserving it through clone", async () => {
  const fixture = await reviewedFixture();
  const humanReviews: KnowledgeHumanReviewPort = {
    resolve: async () => fixture.original
  };
  const create = () => fixture.create(undefined, humanReviews);
  value(await create().mutate(context("reviewed"), {
    ...fixture.input,
    body: fixture.body
  }));
  for (const action of ["validate", "rebuild_projection"]) {
    const current = value(await create().get(context("read"), document))!;
    value(await create().mutate(context(action), {
      schema_version: 1,
      action,
      identity: document,
      expected_revision: 0,
      expected_state_revision: current.state.state_revision,
      reason: "Resolve original human review"
    }));
  }
  const original = value(await create().get(context("read"), document))!;
  expect(original.state.status.effective_ref).toEqual(original.content.metadata.ref);
  const clone = {
    ...document,
    id: "knowledge.reviewed-copy"
  };
  value(await create().mutate(context("clone_review"), {
    schema_version: 1,
    action: "clone",
    identity: clone,
    source: original.content.metadata.ref,
    reason: "Reuse reviewed material"
  }));
  value(await create().mutate(context("validate_clone"), {
    schema_version: 1,
    action: "validate",
    identity: clone,
    expected_revision: 0,
    expected_state_revision: 0,
    reason: "Resolve retained review"
  }));
  const cloned = value(await create().get(context("read"), clone))!;
  expect(cloned.state.status.validation.state).toBe("passed");
  if (cloned.content.body.subtype !== "document") throw new Error("Expected document");
  expect(cloned.content.body.evidence).toEqual(fixture.body.evidence);
  const changed = structuredClone(fixture.body);
  changed.evidence.assessments[0]!.claim = "All movement guarantees attention";
  value(await create().mutate(context("changed_claim"), {
    ...fixture.input,
    action: "update",
    expected_revision: 0,
    body: changed
  }));
  const current = value(await create().get(context("read"), document))!;
  value(await create().mutate(context("stale_review"), {
    schema_version: 1,
    action: "validate",
    identity: document,
    expected_revision: 1,
    expected_state_revision: current.state.state_revision,
    reason: "Check the changed claim"
  }));
  expect(value(await create().get(context("read"), document))!.state.status).toMatchObject({
    validation: {
      state: "failed"
    },
    effective_ref: original.content.metadata.ref
  });
  const page = value(await create().search(context("search"), original.content.metadata.ref, {
    query: "camera",
    limit: 1
  }));
  expect(page.items[0]?.citation.evidence.human_reviews).toEqual([fixture.review]);
});
it("keeps unresolved human-review claims pending and rejects assistant or substituted event evidence", async () => {
  const fixture = await reviewedFixture();
  let original: Awaited<ReturnType<KnowledgeHumanReviewPort["resolve"]>>;
  const create = () => fixture.create(undefined, {
    resolve: async () => original
  });
  value(await create().mutate(context("pending_review"), {
    ...fixture.input,
    body: fixture.body
  }));
  for (const [index, event] of [undefined, {
    ...fixture.original,
    speaker: "assistant" as const
  }, {
    ...fixture.original,
    digest: "f".repeat(64)
  }].entries()) {
    original = event;
    const current = value(await create().get(context("read"), document))!;
    value(await create().mutate(context(`review_${index}`), {
      schema_version: 1,
      action: "validate",
      identity: document,
      expected_revision: 0,
      expected_state_revision: current.state.state_revision,
      reason: "Resolve claimed review"
    }));
    expect(value(await create().get(context("read"), document))!.state.status).toMatchObject({
      validation: {
        state: index === 0 ? "pending" : "failed"
      },
      effective_ref: null
    });
  }
});
it("rejects private evidence references and actual private human reviews before global publication", async () => {
  const fixture = await reviewedFixture();
  const project = {
    kind: "project",
    project_id: `project_${"a".repeat(26)}`
  } as const;
  const access = {
    ...context("private_reference"),
    task_scope: project
  };
  const privateSource = {
    kind: "knowledge_section",
    ref: {
      ...fixture.collectionRef,
      scope: project
    },
    section_id: "private",
    content_digest: fixture.body.source.snapshot.digest,
    offset: 0,
    byte_length: 7,
    quote: "private"
  };
  const body = {
    ...fixture.body,
    evidence: {
      ...fixture.body.evidence,
      human_reviews: [],
      assessments: [{
        ...fixture.body.evidence.assessments[0]!,
        sources: [privateSource]
      }]
    }
  };
  expect(await fixture.create().mutate(access, {
    ...fixture.input,
    body
  })).toMatchObject({
    status: "error",
    error: {
      code: "scope_denied"
    }
  });
  const withPrivateReview = fixture.create(undefined, {
    resolve: async () => ({
      ...fixture.original,
      scope: project
    })
  });
  expect(await withPrivateReview.mutate({
    ...access,
    operation_id: "resource_operation_private_review"
  }, {
    ...fixture.input,
    body: fixture.body
  })).toMatchObject({
    status: "error",
    error: {
      code: "scope_denied"
    }
  });
  expect(value(await fixture.create().get(context("read"), document))).toBeUndefined();
});
