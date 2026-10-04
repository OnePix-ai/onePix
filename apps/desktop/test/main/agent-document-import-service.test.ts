import {
  link,
  rename,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import {
  InMemoryDocumentStore,
  type DocumentStore,
  type RetrievalDocumentV1,
} from "@onepix/retrieval";
import {FilePlanningAttachmentStore} from "@onepix/persistence";
import {installCleanupNativeEvidence} from "../../../../tests/support/configuration-cleanup-native-evidence.js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  AgentDocumentGrantReader,
  AgentDocumentImportService,
} from "../../src/main/agent-document-import-service.js";

const projectId=`project_${"a".repeat(26)}`;
const scope = `project:${projectId}` as const;
const documentId = `doc_${"b".repeat(32)}`;

describe("AgentDocumentImportService", () => {
  let now: number;
  let root: string;
  let selectedPaths: string[];
  let documents: InMemoryDocumentStore;
  let native:Awaited<ReturnType<typeof installCleanupNativeEvidence>>;
  let ownerOrdinal=0;
  let importOrdinal=0;

  beforeEach(async () => {
    now = 1_786_000_000_000;
    native=await installCleanupNativeEvidence("main-document-direct");
    root = native.path;
    const source = join(root, "brief.md");
    await writeFile(source, "First paragraph.\n\nSecond paragraph.");
    selectedPaths = [source];
    documents = new InMemoryDocumentStore();
  });

  afterEach(async () => {
    await native.drain();
    vi.restoreAllMocks();
  });

  async function harness(overrides: { documents?: DocumentStore } = {}) {
    const reader = new AgentDocumentGrantReader({
      dialog: {
        showOpenDialog: async () => ({
          canceled: selectedPaths.length === 0,
          filePaths: selectedPaths,
        }),
      },
      nextGrantId: () => `agent_grant_${"a".repeat(32)}`,
      now: () => now,
    });
    const attachments=new FilePlanningAttachmentStore(join(root,"owners"));
    const identity={owner_id:`owner_${++ownerOrdinal}`,owner_token:"a".repeat(64)};
    const service=new AgentDocumentImportService({documents:overrides.documents??documents,attachments,nextDocumentId:()=>documentId,reader,nextOwner:()=>identity,now:()=>new Date(now).toISOString(),resolveWorkspace:async()=>({scope:{kind:"project",project_id:projectId},workspace_digest:"b".repeat(64)})});
    const owner=await service.beginDraft({workspace:{display_title:"Plan",output_policy:"project",project_id:projectId}});
    return {reader,service,attachments,owner,request:()=>({owner,operation_id:`import_${++importOrdinal}`})};
  }

  test("imports a selected pinned file as chunk records without exposing its path", async () => {
    const { service,request } = await harness();
    const result = await service.importSelectedDocument(request());

    expect(result).toMatchObject({
      display_label: "brief.md",
      document_id: documentId,
      scope,
    });
    expect(result?.chunks).toHaveLength(2);
    await expect(documents.list({ limit: 10, scopes: [scope] })).resolves.toEqual(
      result?.chunks.map((chunk) => ({
        content: chunk.content,
        content_sha256: chunk.content_sha256,
        display_label: chunk.label,
        document_id: result.document_id,
        id: chunk.chunk_id,
        schema_version: 1,
        scope,
        source_sha256: result.source_sha256,
      })),
    );
    expect(JSON.stringify(result)).not.toContain(root);
    expect(JSON.stringify(result)).not.toContain(selectedPaths[0]);
  });

  async function importSelected(){const h=await harness();return h.service.importSelectedDocument(h.request());}

  test("returns undefined on cancellation and rejects links, URLs, and caller paths", async () => {
    selectedPaths = [];
    await expect(importSelected()).resolves.toBeUndefined();

    const source = join(root, "source.txt");
    await writeFile(source, "trusted");
    const linked = join(root, "linked.txt");
    await symlink(source, linked);
    selectedPaths = [linked];
    await expect(importSelected())
      .rejects.toThrow("invalid_resource_grant");

    const hard = join(root, "hard.txt");
    await link(source, hard);
    selectedPaths = [source];
    await expect(importSelected())
      .rejects.toThrow("invalid_resource_grant");

    selectedPaths = ["https://example.invalid/notes.txt"];
    await expect(importSelected())
      .rejects.toThrow("invalid_resource_grant");

    selectedPaths = [source];
    await expect((await harness()).service.importSelectedDocument({ scope, path: source } as never))
      .rejects.toThrow("invalid_import_request");
  });

  test("consumes opaque grants once and rejects expired or forged handles", async () => {
    const { reader, service,request } = await harness();
    const grant = await reader.select();
    expect(grant).toBeDefined();
    await expect(service.importGrant(grant!, request())).resolves.toMatchObject({ document_id: documentId });
    await expect(service.importGrant(grant!, request())).rejects.toThrow("invalid_resource_grant");
    await expect(service.importGrant(Object.freeze({ grant_id: grant!.grant_id }), request()))
      .rejects.toThrow("invalid_resource_grant");

    const stale = await reader.select();
    now += 30_000;
    await expect(service.importGrant(stale!, request())).rejects.toThrow("invalid_resource_grant");
  });

  test("rejects a selected file replaced after its no-follow handle is pinned", async () => {
    const { reader, service,request } = await harness();
    const grant = await reader.select();
    const selected = selectedPaths[0]!;
    await rename(selected, `${selected}.original`);
    await writeFile(selected, "replacement");

    await expect(service.importGrant(grant!, request()))
      .rejects.toThrow("invalid_resource_grant");
  });

  test("retains ambiguous published chunks unbound and never replays the original failed import", async () => {
    const stored = new Map<string, RetrievalDocumentV1>();
    let puts = 0;
    const store: DocumentStore = {
      clearScope: vi.fn(async () => 0),
      delete: vi.fn(async (id: string) => stored.delete(id)),
      get: vi.fn(async (id: string) => stored.get(id)),
      list: vi.fn(async () => []),
      put: vi.fn(async (document: RetrievalDocumentV1) => {
        puts += 1;
        stored.set(document.id, document);
        if (puts === 2) throw new Error("fixture ambiguous write failure");
      }),
    };
    const {service,request,attachments,owner}=await harness({documents:store});
    const original=request();
    await expect(service.importSelectedDocument(original)).rejects.toThrow("fixture ambiguous write failure");
    expect(stored.size).toBe(2);
    expect(store.delete).not.toHaveBeenCalled();
    expect(await attachments.lookupImport(owner,original.operation_id)).toMatchObject({status:"pending"});
    await expect(service.importSelectedDocument(original)).rejects.toThrow("planning_attachment_import_unknown");
    expect(puts).toBe(2);

  });
});
