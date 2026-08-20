import { join } from "node:path";

import {
  agentLearningEvidenceSchema,
  agentLearningEvidenceStateCodec,
  type AgentLearningEvidenceStateV1,
  type AgentLearningEvidenceStorePort,
  type AgentLearningEvidenceV1,
} from "@onepix/agent-execution";
import {
  MAX_JSON_BYTES,
  ensureTasksRoot,
  readPrivateAtomicJson,
  validateTasksRoot,
  writeAtomicCanonicalJson,
} from "@onepix/persistence";

export const AGENT_LEARNING_EVIDENCE_MAX_BYTES = MAX_JSON_BYTES;

const digestPattern = /^[a-f0-9]{64}$/u;
const operationTails = new Map<string, Promise<void>>();

export class FileAgentLearningEvidenceStore implements AgentLearningEvidenceStorePort {
  readonly #evidenceRoot: string;

  constructor(agentRoot: string) {
    this.#evidenceRoot = validateTasksRoot(join(validateTasksRoot(agentRoot), "learning-evidence"));
  }

  readonly get = async (rawDigest: string): Promise<AgentLearningEvidenceStateV1 | undefined> => {
    const digest = parseDigest(rawDigest);
    return enqueueRoot(this.#evidenceRoot, async () => {
      try {
        const root = await ensureTasksRoot(this.#evidenceRoot);
        const state = await readState(root, digest);
        if (state !== undefined && state.fact_digest !== digest) throw storageUnavailable();
        return state;
      } catch {
        throw storageUnavailable();
      }
    });
  };

  readonly record = async (rawEvidence: AgentLearningEvidenceV1): Promise<AgentLearningEvidenceStateV1> => {
    let evidence: AgentLearningEvidenceV1;
    try {
      evidence = agentLearningEvidenceSchema.parse(rawEvidence);
    } catch {
      throw storageUnavailable();
    }
    return enqueueRoot(this.#evidenceRoot, async () => {
      try {
        const root = await ensureTasksRoot(this.#evidenceRoot);
        const current = await readState(root, evidence.fact_digest);
        let next: AgentLearningEvidenceStateV1;
        if (current === undefined) {
          next = agentLearningEvidenceStateCodec.parse({
            context: evidence.context,
            fact_digest: evidence.fact_digest,
            outcome: "completed",
            publication_ids: [],
            schema_version: 1,
            settled: false,
            source_run_ids: [evidence.source_run_id],
          });
        } else if (canonical(current.context) !== canonical(evidence.context)) {
          throw storageUnavailable();
        } else if (current.settled || current.source_run_ids.includes(evidence.source_run_id)) {
          return current;
        } else {
          next = agentLearningEvidenceStateCodec.parse({
            ...current,
            source_run_ids: [...current.source_run_ids, evidence.source_run_id],
          });
        }
        await writeAtomicCanonicalJson(root.path, fileName(evidence.fact_digest), next, root.identity);
        return next;
      } catch {
        throw storageUnavailable();
      }
    });
  };

  readonly markSettled = async (rawDigest: string, publicationIds: readonly string[]): Promise<void> => {
    const digest = parseDigest(rawDigest);
    return enqueueRoot(this.#evidenceRoot, async () => {
      try {
        const root = await ensureTasksRoot(this.#evidenceRoot);
        const current = await readState(root, digest);
        if (current === undefined) throw storageUnavailable();
        const next = agentLearningEvidenceStateCodec.parse({
          ...current,
          publication_ids: [...publicationIds],
          settled: true,
        });
        if (current.settled) {
          if (canonical(current) !== canonical(next)) throw storageUnavailable();
          return;
        }
        await writeAtomicCanonicalJson(root.path, fileName(digest), next, root.identity);
      } catch {
        throw storageUnavailable();
      }
    });
  };
}

async function readState(
  root: Awaited<ReturnType<typeof ensureTasksRoot>>,
  digest: string,
): Promise<AgentLearningEvidenceStateV1 | undefined> {
  return readPrivateAtomicJson(
    root.path,
    fileName(digest),
    agentLearningEvidenceStateCodec.parse,
    root.identity,
  );
}

function enqueueRoot<T>(root: string, operation: () => Promise<T>): Promise<T> {
  const previous = operationTails.get(root) ?? Promise.resolve();
  const pending = previous.catch(() => undefined).then(operation);
  const tail = pending.then(() => undefined, () => undefined);
  operationTails.set(root, tail);
  void tail.finally(() => {
    if (operationTails.get(root) === tail) operationTails.delete(root);
  });
  return pending;
}

export function agentLearningEvidenceFileName(digest: string): string {
  const bytes = Buffer.from(parseDigest(digest), "hex");
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let bits = 0;
  let value = 0;
  let encoded = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      encoded += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) encoded += alphabet[(value << (5 - bits)) & 31];
  return `e${encoded}.json`;
}

const fileName = agentLearningEvidenceFileName;

function parseDigest(value: unknown): string {
  if (typeof value !== "string" || !digestPattern.test(value)) throw storageUnavailable();
  return value;
}

function canonical(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value !== "object") throw storageUnavailable();
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}

function storageUnavailable(): Error {
  return new Error("Agent learning evidence storage unavailable");
}
