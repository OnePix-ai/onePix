import { planningResearchFailureDiagnostic, type PlanningResearchFailureDiagnostic } from "./planning-research-diagnostic.js";
import { createHash } from "node:crypto";

import {
  AgentPlanningFailure,
  agentContextV2Schema,
  agentPlanRequestV2Schema,
  MAX_AGENT_CONTEXT_BYTES,
  type AgentManagedToolsV1,
  type AgentPlanRequestV2,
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
  type AgentPlanningResearchDecisionPort,
} from "@onepix/agent-planning";
import type { BrowserResearchPort, WebSearchPort } from "@onepix/research";
import { freezeResearchAuthorization } from "@onepix/contracts/settings";
import { creationDirection, type CreationResearchAuthorizationV1, sameResourceScope, creationResearchActionSchema, resourceScopeSchema, type ResourceScope } from "@onepix/domain";
import { canonicalCreationValue, type ResourceAccessContext } from "@onepix/application";
import type { SkillRuntimeGrants } from "@onepix/library-management";
import { ToolRegistry } from "@onepix/tools";

type Connectors = CreationResearchAuthorizationV1["connectors"];
export type PlanningResearchScope = (taskId:string) => Promise<Connectors>;

/** The separate planner has no creation ledger. Scoped or metered requests must use the
 * creator’s journaled research tools, whose observations are already available to planning. */
export function planningResearchConnectors(original:CreationResearchAuthorizationV1|undefined,
  settings:Readonly<Record<string,unknown>>, message:string):Connectors {
  if (!original || creationDirection(message).offline) return [];
  const grant = freezeResearchAuthorization(settings, original.connectors, original);
  if (!grant || !creationResearchActionSchema.options.every(id=>id==="web.fetch"||grant.allowed_actions.includes(id))) return [];
  const budget=grant.budget;
  if (budget.max_operations!==null || budget.max_time_ms!==null || budget.max_network_requests!==null ||
      budget.max_bytes!==null || budget.cost_policy?.kind==="bounded") return [];
  return grant.connectors;
}

export function restrictPlanningTools(configured:AgentManagedToolsV1|undefined, scope:Connectors|undefined) {
  if (!configured || scope===undefined || scope.length) return configured;
  const tools=configured.tools.filter(id=>id==="code_interpreter");
  return tools.length ? {...configured,tools} : undefined;
}

export interface PlanningResearchLease {
  assertActive(): void;
  researchDecisions(request: AgentPlanRequestV2): AgentPlanningResearchDecisionPort;
}

export interface PlanningResearchCapture {
  readonly commands: AgentCommandRegistry;
  readonly decisions: AgentPlanningResearchDecisionPort;
  readonly connectors: readonly ("exa" | "tavily")[];
  readonly policy_digest: string;
  readonly budget: AgentPlanRequestV2["budget"];
  readonly autonomy: { readonly allow_safe_local_reads: true; readonly allow_safe_local_writes: false; readonly max_parallel_workers: 1 };
  check(request: AgentPlanRequestV2): void;
  recheck(): Promise<void>;
  grants(context: ResourceAccessContext): Promise<SkillRuntimeGrants>;
}

const connectorSkillIds = new Set([
  "exa-search-connector",
  "tavily-search-connector",
]);

export class DesktopPlanningResearchPort implements AgentPlanningResearchPort {
  readonly #captures = new WeakMap<AgentPlanningResearchDecisionPort, PlanningResearchCapture>();
  readonly #recordFailure: ((event: PlanningResearchFailureDiagnostic) => void) | undefined;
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
    readonly recordFailure?: (event: PlanningResearchFailureDiagnostic) => void;
  }) {
    this.#recordFailure = dependencies.recordFailure;
    this.#browser = dependencies.browser;
    this.#search = dependencies.search;
  }

  /** Current registered public definitions only; this projection cannot dispatch. */
  currentPolicy(rawRequest: AgentPlanRequestV2) {
    const request = agentPlanRequestV2Schema.parse(rawRequest);
    const commands = new AgentCommandRegistry([
      createWebSearchCommandDefinition(this.#search),
      ...createBrowserResearchCommandDefinitions(this.#browser),
    ]).snapshot();
    return {
      policy_digest: planningResearchPolicy(request, commands),
      commands: commands.map(({ id, version }) => ({ id, version })),
    };
  }

  capture(
    rawRequest: AgentPlanRequestV2,
    connectors: readonly ("exa" | "tavily")[],
    lease: PlanningResearchLease,
    rawScope: ResourceScope,
    originalCurrent: () => Promise<void>,
  ): PlanningResearchCapture | undefined {
    const request = agentPlanRequestV2Schema.parse(rawRequest);
    const scope = resourceScopeSchema.parse(rawScope);
    if (!connectors.length || request.budget.max_tool_calls === 0) return undefined;
    lease.assertActive();
    if (typeof originalCurrent !== "function") throw Error("planning_research_original_owner_missing");
    if (connectors.length > 2 || new Set(connectors).size !== connectors.length ||
        connectors.some(id => id !== "exa" && id !== "tavily")) throw Error("planning_research_connector_conflict");
    const admitted = Object.freeze([...connectors]);
    const search: WebSearchPort = this.#search.searchAdmitted ? {
      search: (input, signal) => this.#search.searchAdmitted!(admitted, input, signal),
    } : this.#search;
    const definitions = [
      createWebSearchCommandDefinition(search),
      ...createBrowserResearchCommandDefinitions(this.#browser),
    ];
    const recheck = async () => {
      check(request);
      await originalCurrent();
      check(request);
    };
    const commands = new AgentCommandRegistry(definitions.map(definition => ({
      ...definition,
      execute: async (input, context) => {
        await recheck();
        const result = await definition.execute(input, context);
        await recheck();
        return result;
      },
    })));
    const references = Object.freeze(commands.snapshot().map(({ id, version }) => Object.freeze({ id, version })));
    const tools = new ToolRegistry();
    const requestDigest = sha256(canonicalCreationValue(request));
    const autonomy = Object.freeze({ allow_safe_local_reads: true as const, allow_safe_local_writes: false as const, max_parallel_workers: 1 as const });
    const policyDigest = planningResearchPolicy(request, commands.snapshot());
    const originalDecisions = lease.researchDecisions(request);
    const decisions: AgentPlanningResearchDecisionPort = {
      decide: async (turn, options) => {
        await recheck();
        const decision = await originalDecisions.decide(turn, options);
        await recheck();
        return decision;
      },
    };
    const check = (current: AgentPlanRequestV2) => {
      lease.assertActive();
      if (sha256(canonicalCreationValue(agentPlanRequestV2Schema.parse(current))) !== requestDigest) {
        throw Error("planning_research_original_request_conflict");
      }
    };
    const capture: PlanningResearchCapture = Object.freeze({
      commands, decisions, connectors: admitted, budget: request.budget, autonomy, policy_digest: policyDigest, check, recheck,
      grants: async (context: ResourceAccessContext): Promise<SkillRuntimeGrants> => {
        await recheck();
        if (context.actor !== "agent" || !sameResourceScope(context.task_scope, scope)) {
          throw Error("planning_research_original_scope_conflict");
        }
        return {
          tools, commands: references, capabilities: ["research.web", "research.browser"],
          permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] },
          effect_availability: { schema_version: 1, research: {
            policy_digest: policyDigest, network_policy: "public_only",
            allowed_actions: references.map(({ id }) => creationResearchActionSchema.parse(id)),
          } },
        };
      },
    });
    check(request);
    this.#captures.set(decisions, capture);
    return capture;
  }

  async run(prepared: PreparedAgentPlanningContext, options: { readonly signal: AbortSignal }) {
    try { return await this.#run(prepared, options); }
    catch (error) {
      try { const diagnostic = planningResearchFailureDiagnostic(error, prepared.request.agent_session_id); if (diagnostic) this.#recordFailure?.(diagnostic); }
      catch { /* Observation must preserve the original research failure. */ }
      throw error;
    }
  }

  async #run(
    prepared: PreparedAgentPlanningContext,
    options: { readonly signal: AbortSignal },
  ) {
    if (
      !needsPlanningResearch(prepared.context, prepared.request) ||
      prepared.research_decisions === undefined ||
      prepared.research_connectors === undefined ||
      prepared.request.budget.max_tool_calls === 0
    ) {
      return { prepared, request_count: 0, tool_call_count: 0 };
    }
    if (!prepared.context.planning_methods) assertConnectorGrant(prepared.context, prepared.research_connectors);
    const capture = this.#captures.get(prepared.research_decisions);
    if (!capture) return { prepared, request_count: 0, tool_call_count: 0 };
    capture.check(prepared.request);
    if (canonicalCreationValue(capture.connectors) !== canonicalCreationValue(prepared.research_connectors)) {
      throw Error("planning_research_original_request_conflict");
    }
    if (prepared.context.planning_methods) {
      const coreOwner = prepared.context.planning_research_owner;
      if (planningResearchRequested(prepared.request) && !coreOwner) {
        throw Error("planning_research_original_owner_missing");
      }
      if (coreOwner && (coreOwner.agent_session_id !== prepared.request.agent_session_id ||
          coreOwner.request_digest !== sha256(canonicalCreationValue(prepared.request)) ||
          coreOwner.budget_digest !== sha256(canonicalCreationValue(prepared.request.budget)) ||
          coreOwner.model_digest !== prepared.expected_model_digest ||
          canonicalCreationValue(coreOwner.research) !== canonicalCreationValue({
            policy_digest: capture.policy_digest,
            commands: capture.commands.snapshot().map(({ id, version }) => ({ id, version })),
          }))) {
        throw Error("planning_research_original_owner_conflict");
      }
      for (const projection of researchMethodProofs(prepared.context)) {
        const owner = projection.owner!;
        if (owner.agent_session_id !== prepared.request.agent_session_id ||
            owner.request_digest !== sha256(canonicalCreationValue(prepared.request)) ||
            owner.budget_digest !== sha256(canonicalCreationValue(prepared.request.budget)) ||
            owner.model_digest !== prepared.expected_model_digest ||
            canonicalCreationValue(owner.research) !== canonicalCreationValue({
              policy_digest: capture.policy_digest,
              commands: capture.commands.snapshot().map(({ id, version }) => ({ id, version })),
            })) {
          throw Error("planning_research_original_method_conflict");
        }
      }
    }
    await capture.recheck();
    const commands = capture.commands;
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
    const budgetSignal = AbortSignal.timeout(prepared.request.budget.max_time_ms);
    const boundedSignal = AbortSignal.any([options.signal, budgetSignal]);
    const result = await runner.run({
      approval: {
        approval_id: `research-${sessionDigest.slice(0, 24)}`,
        approved_commands: commandReferences,
        budget: capture.budget,
        bundle_digest: prepared.context.context_digest,
      },
      autonomy: capture.autonomy,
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
    }, { signal: boundedSignal }, (await import("./research-driver.js")).researchConversation).catch((error: unknown) => {
      // A caller or provider timeout can have the same name. Only classify the
      // exact abort reason that won the race and was returned by this runner.
      if (budgetSignal.aborted && boundedSignal.reason === budgetSignal.reason && error === budgetSignal.reason) {
        throw new AgentPlanningFailure({
          code: "over_budget",
          diagnostic: { schema_version: 1, stage: "model_planning", reason: "task_budget_exhausted" },
          retryable: false,
        });
      }
      throw error;
    });
    const context = await appendPlanningResearchContext(prepared.context, result);
    await capture.recheck();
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

export function planningResearchRequested(request: Pick<AgentPlanRequestV2, "capability_requirements" | "managed_tools" | "goal">): boolean {
  return request.capability_requirements.some(capability =>
    capability.startsWith("research.") || capability === "web.search") ||
    request.managed_tools?.tools.includes("web_search") === true ||
    /\b(?:search|research|look up|news|benchmark|fact[- ]check|public sources?|external sources?|(?:current|latest) (?:prices?|rates?|data|events|results|statistics))\b/iu.test(request.goal) ||
    /搜索|调研|联网|上网|查证|查找公开|查询公开|检索公开|最新(?:公开资料|资讯|数据|价格|进展)|新闻/u.test(request.goal);
}

export function needsPlanningResearch(context: AgentContextV2, request?: AgentPlanRequestV2): boolean {
  if (request && planningResearchRequested(request)) return true;
  if (context.planning_methods) return researchMethodProofs(context).length > 0;
  return grantedConnectorIds(context).length > 0;
}

function researchMethodProofs(context: AgentContextV2) {
  return (context.planning_methods ?? []).filter(projection => {
    if (projection.role !== "method" || projection.original_planning_eligibility.state !== "usable" || !projection.owner?.research) return false;
    const metadata = context.skill_manifests.find(method => method.id === projection.ref.id);
    return metadata?.execution?.allowed_commands.some(command =>
      command.id === "web.search" && projection.owner!.research!.commands.some(actual => actual.id === command.id && actual.version === command.version)) === true;
  });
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

function planningResearchPolicy(request: AgentPlanRequestV2, commands: ReturnType<AgentCommandRegistry["snapshot"]>) {
  return sha256(canonicalCreationValue({
    schema_version: 1,
    request_digest: sha256(canonicalCreationValue(request)),
    agent_session_id: request.agent_session_id,
    network_policy: "public_only",
    commands,
    budget: request.budget,
    autonomy: { allow_safe_local_reads: true, allow_safe_local_writes: false, max_parallel_workers: 1 },
  }));
}
