import type { JsonValue } from "@onepix/agent-contracts";

import { agentRunSchema, type AgentRunV1 } from "./contracts.js";

const runIdPattern = /^run_[a-f0-9]{32}$/u;

export interface AgentRunStorePort {
  get(runId: string): Promise<AgentRunV1 | undefined>;
  put(run: AgentRunV1): Promise<void>;
}

export class InMemoryAgentRunStore implements AgentRunStorePort {
  readonly #entries = new Map<string, { readonly canonical: string; readonly run: AgentRunV1 }>();
  #tail: Promise<void> = Promise.resolve();

  readonly get = async (runId: string): Promise<AgentRunV1 | undefined> => {
    assertRunId(runId);
    await this.#tail;
    const entry = this.#entries.get(runId);
    return entry === undefined ? undefined : immutableRun(entry.run);
  };

  readonly put = async (rawRun: AgentRunV1): Promise<void> => {
    const { canonical, run } = parseStoredRun(rawRun);
    const pending = this.#tail.then(() => {
      const previous = this.#entries.get(run.request.run_id);
      assertRevision(previous, run, canonical);
      if (previous === undefined || previous.run.revision < run.revision) {
        this.#entries.set(run.request.run_id, { canonical, run });
      }
    });
    this.#tail = pending.catch(() => undefined);
    return pending;
  };
}

export function captureAgentRunStore(rawStore: AgentRunStorePort): AgentRunStorePort {
  if (rawStore === null || typeof rawStore !== "object" || Array.isArray(rawStore)) {
    throw invalidStorePort();
  }
  const keys = Reflect.ownKeys(rawStore);
  if (keys.length !== 2 || !keys.includes("get") || !keys.includes("put")) {
    throw invalidStorePort();
  }
  const getDescriptor = Object.getOwnPropertyDescriptor(rawStore, "get");
  const putDescriptor = Object.getOwnPropertyDescriptor(rawStore, "put");
  if (
    getDescriptor === undefined || putDescriptor === undefined ||
    "get" in getDescriptor || "set" in getDescriptor ||
    "get" in putDescriptor || "set" in putDescriptor ||
    typeof getDescriptor.value !== "function" || typeof putDescriptor.value !== "function"
  ) throw invalidStorePort();
  return Object.freeze({
    get: getDescriptor.value.bind(rawStore) as AgentRunStorePort["get"],
    put: putDescriptor.value.bind(rawStore) as AgentRunStorePort["put"],
  });
}

function canonicalAgentRunJsonUnchecked(run: AgentRunV1): string {
  return `${canonicalJson(run as unknown as JsonValue)}\n`;
}

function immutableAgentRun(rawRun: unknown): AgentRunV1 {
  return parseStoredRun(rawRun).run;
}

export const agentRunSnapshotCodec = Object.freeze({
  parse: immutableAgentRun,
  serialize(rawRun: AgentRunV1): string {
    return parseStoredRun(rawRun).canonical;
  },
});

function parseStoredRun(rawRun: unknown): { readonly canonical: string; readonly run: AgentRunV1 } {
  let parsed: AgentRunV1;
  try {
    parsed = agentRunSchema.parse(rawRun);
  } catch {
    throw new Error("Agent run snapshot is invalid");
  }
  const run = immutableRun(parsed);
  return { canonical: canonicalAgentRunJsonUnchecked(run), run };
}

function immutableRun(run: AgentRunV1): AgentRunV1 {
  return deepFreeze(structuredClone(run));
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

function assertRevision(
  previous: { readonly canonical: string; readonly run: AgentRunV1 } | undefined,
  next: AgentRunV1,
  canonical: string,
): void {
  if (previous === undefined) return;
  if (
    next.revision < previous.run.revision ||
    (next.revision === previous.run.revision && canonical !== previous.canonical)
  ) throw new Error("Agent run revision conflict");
}

function assertRunId(runId: string): void {
  if (typeof runId !== "string" || !runIdPattern.test(runId)) {
    throw new Error("Agent run ID is invalid");
  }
}

function canonicalJson(value: JsonValue | undefined): string {
  if (value === undefined) throw new Error("Agent run snapshot is invalid");
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(value).sort().flatMap((key) => {
    const nested = value[key] as JsonValue | undefined;
    return nested === undefined ? [] : [`${JSON.stringify(key)}:${canonicalJson(nested)}`];
  }).join(",")}}`;
}

function invalidStorePort(): Error {
  return new Error("Agent run store port is invalid");
}
