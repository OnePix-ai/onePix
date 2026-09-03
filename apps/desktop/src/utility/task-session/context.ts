import { createHash } from "node:crypto";

import {
  agentConversationContextItemSchema,
  agentConversationSkillSchema,
  type AgentConversationContextItemV1,
  type AgentConversationSkillV1,
} from "@onepix/agent-contracts";
import type { TaskSessionV1 } from "@onepix/domain";
import type { ManagedLibraryRecordV1 } from "@onepix/library-management";
import {
  MAX_AGENT_DOCUMENT_CHUNKS,
  type DocumentStore,
  type RetrievalDocumentV1,
} from "@onepix/retrieval";

const MAX_CONTEXT_ITEMS = 32;
const MAX_CONTEXT_ITEM_BYTES = 8_000;

export async function loadTaskSessionConversationContext({
  documents,
  records,
  signal,
  taskSession,
}: {
  readonly documents: DocumentStore;
  readonly records: readonly ManagedLibraryRecordV1[];
  readonly signal?: AbortSignal;
  readonly taskSession: TaskSessionV1;
}): Promise<{
  readonly context: readonly AgentConversationContextItemV1[];
  readonly skills: readonly AgentConversationSkillV1[];
}> {
  signal?.throwIfAborted();
  const selectedDocuments = taskSession.agent_composition?.context_documents ?? [];
  const firstChunks = new Map<string, RetrievalDocumentV1>();
  for (const reference of selectedDocuments) {
    const first = await documents.get(`${reference.document_id}.chunk-0001`);
    signal?.throwIfAborted();
    if (!isSelectedDocumentChunk(first, reference.document_id, taskSession.project_id)) {
      throw missingContextError();
    }
    firstChunks.set(reference.document_id, first);
  }

  const context: AgentConversationContextItemV1[] = [];
  for (const reference of selectedDocuments) {
    const first = firstChunks.get(reference.document_id);
    if (first === undefined) throw missingContextError();
    context.push(parseSelectedDocument(first));
  }
  for (const reference of selectedDocuments) {
    for (let ordinal = 2; ordinal <= MAX_AGENT_DOCUMENT_CHUNKS; ordinal += 1) {
      if (context.length >= MAX_CONTEXT_ITEMS) break;
      const id = `${reference.document_id}.chunk-${ordinal.toString().padStart(4, "0")}`;
      const chunk = await documents.get(id);
      signal?.throwIfAborted();
      if (chunk === undefined) break;
      if (!isSelectedDocumentChunk(chunk, reference.document_id, taskSession.project_id)) {
        throw missingContextError();
      }
      context.push(parseSelectedDocument(chunk));
    }
  }

  const eligible = records.filter((record) =>
    record.status === "active" &&
    (record.scope.kind === "global" || record.scope.project_id === taskSession.project_id)
  ).sort((left, right) => left.id.localeCompare(right.id));
  const skillRecords = new Map(eligible.flatMap((record) => {
    if (record.kind !== "skill") return [];
    const manifest = record.definition.kind === "manifest-v1"
      ? record.definition.manifest
      : record.definition.bundle.manifest;
    return [[`${manifest.id}@${manifest.version}`, manifest] as const];
  }));
  const skills: AgentConversationSkillV1[] = [];
  const selectedSkills = taskSession.agent_composition?.selected_skills ?? [];
  if (selectedSkills.length > 32) throw missingContextError();
  for (const reference of selectedSkills) {
    const manifest = skillRecords.get(`${reference.id}@${reference.version}`);
    if (manifest === undefined) throw missingContextError();
    const parsed = agentConversationSkillSchema.safeParse({
      id: manifest.id,
      summary: boundedConversationText(
        manifest.schema_version === 1 ? manifest.instructions : manifest.description,
        MAX_CONTEXT_ITEM_BYTES,
      ),
      version: manifest.version,
    });
    if (!parsed.success) throw missingContextError();
    skills.push(parsed.data);
  }

  for (const record of eligible) {
    if (record.kind === "skill" || context.length >= MAX_CONTEXT_ITEMS) continue;
    const value = record.kind === "memory"
      ? { content: record.content, kind: "memory" as const, label: record.name }
      : record.kind === "knowledge-document"
      ? { content: record.content, kind: "knowledge" as const, label: record.display_name }
      : {
          content: record.description || record.display_name,
          kind: "knowledge" as const,
          label: record.display_name,
        };
    const parsed = agentConversationContextItemSchema.safeParse({
      content: boundedConversationText(value.content, MAX_CONTEXT_ITEM_BYTES),
      content_digest: createHash("sha256").update(value.content, "utf8").digest("hex"),
      kind: value.kind,
      label: value.label,
    });
    if (parsed.success) context.push(parsed.data);
  }
  return { context, skills };
}

function isSelectedDocumentChunk(
  document: RetrievalDocumentV1 | undefined,
  documentId: string,
  projectId: string | undefined,
): document is RetrievalDocumentV1 {
  return document !== undefined && document.document_id === documentId &&
    (document.scope === "user:global" ||
      (projectId !== undefined && document.scope === `project:${projectId}`));
}

function parseSelectedDocument(
  document: RetrievalDocumentV1,
): AgentConversationContextItemV1 {
  const parsed = agentConversationContextItemSchema.safeParse({
    content: boundedConversationText(document.content, MAX_CONTEXT_ITEM_BYTES),
    content_digest: document.content_sha256,
    kind: "knowledge",
    label: document.display_label ?? document.document_id ?? document.id,
  });
  if (!parsed.success) throw missingContextError();
  return parsed.data;
}

function boundedConversationText(value: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  let output = "";
  for (const character of value) {
    if (encoder.encode(output + character).byteLength > maxBytes) break;
    output += character;
  }
  return output || "未提供摘要";
}

function missingContextError(): Error & {
  readonly code: "CONFIG_MISSING";
  readonly retryable: false;
} {
  return Object.assign(new Error("task_session_context_missing"), {
    code: "CONFIG_MISSING" as const,
    retryable: false as const,
  });
}
