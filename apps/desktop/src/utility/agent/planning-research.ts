import { createHash } from "node:crypto";

import {
  agentContextV2Schema,
  MAX_AGENT_CONTEXT_BYTES,
  type AgentContextV2,
  type PlanningResearchResultV1,
} from "@onepix/agent-contracts";
import {
  AgentCommandRegistry,
  createBrowserResearchCommandDefinitions,
  createWebSearchCommandDefinition,
  ManagedPlanningResearchRunner,
} from "@onepix/agent-execution";
import {
  canonicalJson,
  canonicalSha256,
  type AgentPlanningResearchPort,
  type PreparedAgentPlanningContext,
} from "@onepix/agent-planning";
import type { BrowserResearchPort, WebSearchPort } from "@onepix/research";

const connectorSkillIds = new Set([
  "exa-search-connector",
  "tavily-search-connector",
]);

export class DesktopPlanningResearchPort implements AgentPlanningResearchPort {
  readonly #browser: BrowserResearchPort;
  readonly #search: WebSearchPort & {
    searchAdmitted?(
      connectors: readonly ("exa" | "tavily")[],
      request: Parameters<WebSearchPort["search"]>[0],
      signal: AbortSignal,
    ): ReturnType<WebSearchPort["search"]>;
  };

  constructor(dependencies: {
    readonly browser: BrowserResearchPort;
    readonly search: WebSearchPort;
  }) {
    this.#browser = dependencies.browser;
    this.#search = dependencies.search;
  }

  async run(
    prepared: PreparedAgentPlanningContext,
    options: { readonly signal: AbortSignal },
  ) {
    if (
      !needsPlanningResearch(prepared.context) ||
      prepared.research_decisions === undefined ||
      prepared.research_connectors === undefined ||
      prepared.request.budget.max_tool_calls === 0
    ) {
      return { prepared, request_count: 0, tool_call_count: 0 };
    }
    assertConnectorGrant(prepared.context, prepared.research_connectors);
    const admittedSearch: WebSearchPort = this.#search.searchAdmitted === undefined
      ? this.#search
      : {
          search: (request, signal) => this.#search.searchAdmitted!(
            prepared.research_connectors!,
            request,
            signal,
          ),
        };
    const commands = new AgentCommandRegistry([
      createWebSearchCommandDefinition(admittedSearch),
      ...createBrowserResearchCommandDefinitions(this.#browser),
    ]);
    const commandReferences = commands.snapshot().map(({ id, version }) => ({ id, version }));
    const sessionDigest = createHash("sha256")
      .update(prepared.request.agent_session_id, "utf8")
      .digest("hex");
    const runner = new ManagedPlanningResearchRunner({
      artifacts: {
        async verify(artifact) {
          return artifact.digest === createHash("sha256")
            .update(JSON.stringify(artifact.content), "utf8")
            .digest("hex");
        },
      },
      commands,
      decisions: prepared.research_decisions,
    });
    const boundedSignal = AbortSignal.any([
      options.signal,
      AbortSignal.timeout(prepared.request.budget.max_time_ms),
    ]);
    const result = await runner.run({
      approval: {
        approval_id: `research-${sessionDigest.slice(0, 24)}`,
        approved_commands: commandReferences,
        budget: prepared.request.budget,
        bundle_digest: prepared.context.context_digest,
      },
      autonomy: {
        allow_safe_local_reads: true,
        allow_safe_local_writes: false,
        max_parallel_workers: 1,
      },
      goal: prepared.request.goal,
      max_model_turns: Math.min(32, Math.max(4, prepared.request.budget.max_tool_calls + 3)),
      required_artifact_kinds: ["research-dossier"],
      run_id: `run_${sessionDigest.slice(0, 32)}`,
      schema_version: 1,
      task: {
        allocated_write_paths: [],
        allowed_commands: commandReferences,
        depends_on: [],
        goal: prepared.request.goal,
        id: `agtask_${sessionDigest.slice(0, 32)}`,
        max_retries: 1,
        max_turns: Math.min(32, Math.max(4, prepared.request.budget.max_tool_calls + 3)),
        required_artifact_kinds: ["research-dossier"],
        skill: { id: "web-research", version: prepared.request.skill_set_version },
        worker_role: "web-research-worker",
      },
    }, { signal: boundedSignal });
    const context = await appendPlanningResearchContext(prepared.context, result);
    return {
      prepared: {
        ...prepared,
        context,
        validation: { ...prepared.validation, context },
      },
      request_count: result.request_count,
      tool_call_count: result.tool_call_count,
    };
  }
}

export function needsPlanningResearch(context: AgentContextV2): boolean {
  return grantedConnectorIds(context).length > 0;
}

function assertConnectorGrant(
  context: AgentContextV2,
  connectors: readonly ("exa" | "tavily")[],
): void {
  const granted = grantedConnectorIds(context);
  if (
    connectors.length !== granted.length ||
    connectors.some((id) => !granted.includes(id))
  ) throw new Error("Planning research connector grant does not match the assembled context");
}

function grantedConnectorIds(context: AgentContextV2): ("exa" | "tavily")[] {
  const manifests = new Map(context.skill_manifests.map((manifest) => [manifest.id, manifest]));
  return context.available_skills.flatMap(({ id }) => {
    if (!connectorSkillIds.has(id)) return [];
    const manifest = manifests.get(id);
    if (!manifest?.allowed_tools.some((tool) => tool.id === "web.search")) return [];
    return [id === "exa-search-connector" ? "exa" as const : "tavily" as const];
  });
}

export async function appendPlanningResearchContext(
  context: AgentContextV2,
  research: PlanningResearchResultV1,
): Promise<AgentContextV2> {
  const dossier = boundedResearchDossier(research);
  const dossierDigest = sha256(dossier.content);
  let augmented = await appendPlanningResearchContextItems(context, [{
    content: dossier.content,
    content_digest: dossierDigest,
    scope: { id: "external-research", kind: "episodic" as const },
    stable_id: `research.dossier.${dossierDigest.slice(0, 24)}`,
    truncated: dossier.truncated,
  }]);
  for (const source of [...research.sources]
    .sort((left, right) => left.source_id.localeCompare(right.source_id))
    .slice(0, 15)) {
    const content = canonicalJson({
      canonical_url: source.canonical_url,
      retrieved_at: source.retrieved_at,
      schema_version: 1,
      source_content_digest: source.content_digest,
      source_id: source.source_id,
      title: source.title,
      type: "external-research-source",
    });
    const contentDigest = sha256(content);
    try {
      augmented = await appendPlanningResearchContextItems(augmented, [{
        citation: {
          chunk_id: source.source_id,
          content_digest: contentDigest,
          display_label: source.title,
          document_id: `web.${source.source_id}`,
          scope: { id: "external-research", kind: "episodic" as const },
        },
        content,
        content_digest: contentDigest,
        scope: { id: "external-research", kind: "episodic" as const },
        stable_id: `research.source.${source.source_id}`,
        truncated: false,
      }]);
    } catch {
      break;
    }
  }
  return augmented;
}

export async function appendPlanningResearchContextItems(
  context: AgentContextV2,
  items: AgentContextV2["context_items"],
): Promise<AgentContextV2> {
  const byId = new Map(context.context_items.map((item) => [item.stable_id, item]));
  for (const item of items) {
    const existing = byId.get(item.stable_id);
    if (existing !== undefined && canonicalJson(existing) !== canonicalJson(item)) {
      throw new Error("Planning research context item conflicts with existing context");
    }
    byId.set(item.stable_id, item);
  }
  const withoutDigest = {
    ...context,
    context_items: [...byId.values()].sort((left, right) =>
      left.stable_id.localeCompare(right.stable_id)
    ),
  };
  const { context_digest: _previousDigest, ...digestInput } = withoutDigest;
  const candidate = {
    ...withoutDigest,
    context_digest: await canonicalSha256(digestInput),
  };
  if (new TextEncoder().encode(canonicalJson(candidate)).byteLength > MAX_AGENT_CONTEXT_BYTES) {
    throw new Error("Planning research context exceeds the bounded Agent context");
  }
  return agentContextV2Schema.parse(candidate);
}

function boundedResearchDossier(research: PlanningResearchResultV1): {
  readonly content: string;
  readonly truncated: boolean;
} {
  const full = canonicalJson({
    artifacts: research.artifacts,
    schema_version: 1,
    sources: research.sources,
    type: "external-research-dossier",
  });
  if (new TextEncoder().encode(full).byteLength <= 60 * 1_024) {
    return { content: full, truncated: false };
  }
  const projectedSources = [...research.sources]
    .sort((left, right) => left.source_id.localeCompare(right.source_id));
  let content = "";
  do {
    content = canonicalJson({
      artifacts: research.artifacts.map(({ artifact_id, digest, kind, source_ids }) => ({
        artifact_id,
        digest,
        kind,
        source_ids,
      })),
      omitted_source_count: research.sources.length - projectedSources.length,
      schema_version: 1,
      sources: projectedSources,
      type: "external-research-dossier",
    });
    if (new TextEncoder().encode(content).byteLength <= 60 * 1_024) break;
    projectedSources.pop();
  } while (projectedSources.length > 0);
  if (new TextEncoder().encode(content).byteLength > 60 * 1_024) {
    throw new Error("Planning research dossier exceeds the bounded context item size");
  }
  return { content, truncated: true };
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
