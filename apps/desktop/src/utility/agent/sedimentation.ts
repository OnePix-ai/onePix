import {
  agentLearningPublicationSchema,
  type AgentLearningPublicationV1,
  type AgentSedimentationLibraryPort,
} from "@onepix/agent-execution";
import {
  LibraryManagementService,
  managedLibraryRecordSchema,
  type ManagedLibraryRecordV1,
} from "@onepix/library-management";

export class DesktopAgentSedimentationLibrary implements AgentSedimentationLibraryPort {
  readonly #clock: { readonly now: () => string };
  readonly #library: LibraryManagementService;

  constructor(dependencies: {
    readonly clock: { readonly now: () => string };
    readonly library: LibraryManagementService;
  }) {
    if (
      dependencies === null || typeof dependencies !== "object" || Array.isArray(dependencies) ||
      Reflect.ownKeys(dependencies).some((key) => key !== "clock" && key !== "library") ||
      typeof dependencies.clock?.now !== "function" ||
      !(dependencies.library instanceof LibraryManagementService)
    ) throw new Error("Desktop Agent sedimentation library is invalid");
    this.#clock = Object.freeze({ now: dependencies.clock.now.bind(dependencies.clock) });
    this.#library = dependencies.library;
  }

  readonly get = async (recordId: string): Promise<AgentLearningPublicationV1 | undefined> => {
    const record = await this.#library.get(recordId);
    if (record === undefined) return undefined;
    return publicationFromRecord(record);
  };

  readonly publish = async (rawPublication: AgentLearningPublicationV1): Promise<
    | { readonly publication: AgentLearningPublicationV1; readonly status: "applied" }
    | { readonly status: "conflict" }
  > => {
    const publication = agentLearningPublicationSchema.parse(rawPublication);
    const record = recordFromPublication(publication, this.#clock.now());
    const result = await this.#library.mutate({
      actor: "agent",
      expected_revision: null,
      operation: "upsert",
      record,
      record_id: record.id,
      schema_version: 1,
    });
    if (result.status !== "applied" || result.record === null) {
      return Object.freeze({ status: "conflict" as const });
    }
    return Object.freeze({
      publication: publicationFromRecord(result.record),
      status: "applied" as const,
    });
  };
}

function recordFromPublication(
  publication: AgentLearningPublicationV1,
  timestamp: string,
): ManagedLibraryRecordV1 {
  const common = {
    created_at: timestamp,
    id: publication.record_id,
    origin: "agent-created" as const,
    revision: 0,
    schema_version: 1 as const,
    scope: publication.scope,
    updated_at: timestamp,
  };
  switch (publication.kind) {
    case "memory":
      return managedLibraryRecordSchema.parse({
        ...common,
        content: publication.content,
        kind: "memory",
        name: publication.name,
        status: publication.status,
      });
    case "knowledge":
      return managedLibraryRecordSchema.parse({
        ...common,
        description: publication.description,
        display_name: publication.display_name,
        kind: "knowledge-collection",
        status: publication.status,
        version: publication.version,
      });
    case "skill":
      return managedLibraryRecordSchema.parse({
        ...common,
        kind: "skill",
        definition: { kind: "manifest-v1", manifest: publication.manifest },
        status: publication.status,
        validation_issues: [],
      });
  }
}

function publicationFromRecord(rawRecord: ManagedLibraryRecordV1): AgentLearningPublicationV1 {
  const record = managedLibraryRecordSchema.parse(rawRecord);
  const factDigest = digestFromRecord(record);
  switch (record.kind) {
    case "memory":
      return agentLearningPublicationSchema.parse({
        content: record.content,
        fact_digest: factDigest,
        kind: "memory",
        name: record.name,
        record_id: record.id,
        schema_version: 1,
        scope: record.scope,
        status: record.status,
      });
    case "knowledge-collection":
      return agentLearningPublicationSchema.parse({
        description: record.description,
        display_name: record.display_name,
        fact_digest: factDigest,
        kind: "knowledge",
        record_id: record.id,
        schema_version: 1,
        scope: record.scope,
        status: record.status,
        version: record.version,
      });
    case "skill":
      if (record.definition.kind !== "manifest-v1") {
        throw new Error("Desktop Agent sedimentation requires a V1 Skill definition");
      }
      return agentLearningPublicationSchema.parse({
        fact_digest: factDigest,
        kind: "skill",
        manifest: record.definition.manifest,
        record_id: record.id,
        schema_version: 1,
        scope: record.scope,
        status: record.status,
      });
    case "knowledge-document":
      throw new Error("Desktop Agent sedimentation record is invalid");
  }
}

function digestFromRecord(record: ManagedLibraryRecordV1): string {
  const kind = record.kind === "knowledge-collection" ? "knowledge" : record.kind;
  const match = new RegExp(`^sediment-${kind}-([a-f0-9]{64})$`, "u").exec(record.id);
  if (match?.[1] === undefined) throw new Error("Desktop Agent sedimentation record is invalid");
  return match[1];
}
