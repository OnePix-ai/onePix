import {
  agentContextV2Schema,
  agentPlanCandidateV2Schema,
  agentPlanRequestV2Schema,
  preflightSafeJsonValue,
  type AgentContextV2,
  type AgentPlanCandidateV2,
  type AgentPlanRequestV2,
  type AgentPlanCandidateV2Result,
  type AgentRunOptionsV2,
  type AgentRuntimePortV2,
} from "@onepix/agent-contracts";

import { canonicalJson } from "./canonical.js";

export interface AgentFixtureEntryV1 {
  readonly candidate: AgentPlanCandidateV2;
  readonly context: AgentContextV2;
  readonly request: AgentPlanRequestV2;
}

const disabledResult = Object.freeze({
  reason: "agent_disabled" as const,
  status: "disabled" as const,
});

function abortError(): DOMException {
  return new DOMException("The Agent planning request was aborted", "AbortError");
}

function fixtureKey(request: AgentPlanRequestV2, context: AgentContextV2): string {
  return canonicalJson({ context, request });
}

function parseFixtureEntry(rawEntry: unknown): AgentFixtureEntryV1 {
  const snapshot = preflightSafeJsonValue(rawEntry, {
    maxArrayItems: 8_192,
    maxDepth: 128,
    maxNodes: 131_072,
    maxObjectKeys: 4_096,
    maxSerializedBytes: 2 * 1_024 * 1_024,
    maxStringBytes: 1024 * 1_024,
  });
  if (
    !snapshot.ok ||
    snapshot.value === null ||
    Array.isArray(snapshot.value) ||
    typeof snapshot.value !== "object"
  ) {
    throw new Error("Invalid Agent fixture entry");
  }
  const keys = Object.keys(snapshot.value);
  const allowedKeys = new Set([
    "candidate",
    "context",
    "expected_execution_request",
    "id",
    "request",
  ]);
  if (
    !["candidate", "context", "request"].every((key) => keys.includes(key)) ||
    keys.some((key) => !allowedKeys.has(key))
  ) {
    throw new Error("Invalid Agent fixture entry");
  }
  const request = agentPlanRequestV2Schema.parse(snapshot.value.request);
  const context = agentContextV2Schema.parse(snapshot.value.context);
  const candidate = agentPlanCandidateV2Schema.parse(snapshot.value.candidate);
  if (request.agent_session_id !== context.agent_session_id) {
    throw new Error("Agent fixture request and context sessions do not match");
  }
  return { candidate, context, request };
}

export class FixtureAgentRuntime implements AgentRuntimePortV2 {
  readonly #candidates = new Map<string, AgentPlanCandidateV2>();

  constructor(entries: readonly AgentFixtureEntryV1[]) {
    if (!Array.isArray(entries) || entries.length === 0) {
      throw new Error("FixtureAgentRuntime requires at least one reviewed fixture");
    }
    for (const rawEntry of entries) {
      const entry = parseFixtureEntry(rawEntry);
      const key = fixtureKey(entry.request, entry.context);
      if (this.#candidates.has(key)) {
        throw new Error("Duplicate Agent fixture entry");
      }
      this.#candidates.set(key, entry.candidate);
    }
  }

  async plan(
    rawRequest: AgentPlanRequestV2,
    rawContext: AgentContextV2,
    options: AgentRunOptionsV2,
  ): Promise<AgentPlanCandidateV2Result> {
    if (options.signal.aborted) {
      throw abortError();
    }
    const request = agentPlanRequestV2Schema.parse(rawRequest);
    const context = agentContextV2Schema.parse(rawContext);
    if (request.agent_session_id !== context.agent_session_id) {
      throw new Error("Agent request and context sessions do not match");
    }
    const candidate = this.#candidates.get(fixtureKey(request, context));
    if (candidate === undefined) {
      return { ...disabledResult };
    }
    const result = {
      candidate: agentPlanCandidateV2Schema.parse(candidate),
      status: "candidate" as const,
    };
    if (options.signal.aborted) {
      throw abortError();
    }
    return result;
  }
}
