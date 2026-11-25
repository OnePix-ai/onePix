import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, unlink, type FileHandle } from "node:fs/promises";
import { join } from "node:path";

import {
  reportedModelIdSchema,
  taskIdSchema,
  taskResourceUsageSchema,
  type TaskId,
  type TaskResourceUsageV1,
} from "@onepix/domain";

import {
  asStorageFailure,
  ensureTaskDirectory,
  errorCode,
  getExistingTaskDirectory,
  noFollowFlag,
  readAtomicJson,
  StorageFailure,
  validateTasksRoot,
  withDirectoryGuard,
  writeAtomicCanonicalJson,
} from "./atomic-json.js";
import { withProcessTaskLock } from "./task-lock.js";

const RESOURCE_USAGE_FILE = "resource-usage.json";
const MAX_OBSERVATIONS = 10_000;
const MAX_REQUESTS = 5_000;
const OBSERVATION_KEY = /^task_usage_observation_[a-f0-9]{64}$/u;
const REQUEST_KEY = /^task_usage_request_[a-f0-9]{64}$/u;
const INTERVAL_KEY = /^task_usage_interval_[a-f0-9]{64}$/u;
const EPOCH_ID = /^task_usage_epoch_[a-z0-9]{26}$/u;

interface UsageTokenObservation {
  readonly input_tokens: number;
  readonly output_tokens: number;
}

interface MutationBase {
  readonly idempotency_key: string;
  readonly kind: string;
}

export type TaskResourceUsageMutationV1 =
  | MutationBase & { readonly kind: "planning-unavailable" }
  | MutationBase & {
      readonly epoch_id: string;
      readonly kind: "generation-request";
      readonly monotonic_ms: number;
      readonly request_key: string;
      readonly token_applicable: boolean;
    }
  | MutationBase & {
      readonly epoch_id: string;
      readonly kind: "generation-response";
      readonly reported_model_id?: string;
      readonly monotonic_ms: number;
      readonly request_key: string;
      readonly usage?: UsageTokenObservation;
    }
  | MutationBase & {
      readonly epoch_id: string;
      readonly interval_key: string;
      readonly kind: "active-start";
      readonly monotonic_ms: number;
      readonly resume_interrupted?: true;
    }
  | MutationBase & {
      readonly epoch_id: string;
      readonly interval_key?: string;
      readonly kind: "active-stop";
      readonly monotonic_ms: number;
    }
  | MutationBase & {
      readonly eligible: false;
      readonly kind: "cache";
    }
  | MutationBase & {
      readonly eligible: true;
      readonly hit: boolean;
      readonly kind: "cache";
    };

interface AppliedObservation {
  readonly digest: string;
  readonly key: string;
}

interface ActiveInterval {
  readonly epoch_id: string;
  readonly interval_key: string;
  readonly monotonic_ms: number;
}

interface FirstRequest {
  readonly epoch_id: string;
  readonly monotonic_ms: number;
  readonly request_key: string;
}

interface GenerationRequestState extends FirstRequest {
  readonly reported_model_id?: string;
  readonly request_key: string;
  readonly response_epoch_id: string | null;
  readonly response_monotonic_ms: number | null;
  readonly token_applicable: boolean;
  readonly usage_recorded: boolean;
  readonly validated: boolean;
}

interface TaskResourceUsageRecordV1 {
  readonly active_interval: ActiveInterval | null;
  readonly applied_observations: readonly AppliedObservation[];
  readonly first_request: FirstRequest | null;
  readonly interval_keys: readonly string[];
  readonly requests: readonly GenerationRequestState[];
  readonly schema_version: 1;
  readonly snapshot: TaskResourceUsageV1;
  readonly task_id: TaskId;
  readonly token_applicable_requests: number;
  readonly token_reported_requests: number;
}

export interface TaskResourceUsageStore {
  delete(taskId: TaskId): Promise<boolean>;
  load(taskId: TaskId): Promise<TaskResourceUsageV1 | undefined>;
  observe(
    taskId: TaskId,
    mutation: TaskResourceUsageMutationV1,
  ): Promise<TaskResourceUsageV1>;
}

export class FsTaskResourceUsageStore implements TaskResourceUsageStore {
  readonly #tasksRoot: string;

  constructor(tasksRoot: string) {
    this.#tasksRoot = validateTasksRoot(tasksRoot);
  }

  async delete(taskIdValue: TaskId): Promise<boolean> {
    try {
      const taskId = parseTaskId(taskIdValue);
      return await withProcessTaskLock(this.#tasksRoot, taskId, async () => {
        const directory = await getExistingTaskDirectory(this.#tasksRoot, taskId);
        if (directory === undefined) return false;
        return removeUsage(directory.path, directory.identity);
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async load(taskIdValue: TaskId): Promise<TaskResourceUsageV1 | undefined> {
    try {
      const taskId = parseTaskId(taskIdValue);
      return await withProcessTaskLock(this.#tasksRoot, taskId, async () => {
        const directory = await getExistingTaskDirectory(this.#tasksRoot, taskId);
        if (directory === undefined) return undefined;
        const record = await readAtomicJson(
          directory.path,
          RESOURCE_USAGE_FILE,
          parseRecord,
          directory.identity,
        );
        if (record !== undefined && record.task_id !== taskId) throw new StorageFailure();
        return record?.snapshot;
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }

  async observe(
    taskIdValue: TaskId,
    mutationValue: TaskResourceUsageMutationV1,
  ): Promise<TaskResourceUsageV1> {
    try {
      const taskId = parseTaskId(taskIdValue);
      const mutation = parseMutation(mutationValue);
      const digest = mutationDigest(mutation);
      return await withProcessTaskLock(this.#tasksRoot, taskId, async () => {
        const directory = await ensureTaskDirectory(this.#tasksRoot, taskId);
        const current = await readAtomicJson(
          directory.path,
          RESOURCE_USAGE_FILE,
          parseRecord,
          directory.identity,
        ) ?? emptyRecord(taskId);
        if (current.task_id !== taskId) throw new StorageFailure();
        const applied = current.applied_observations.find(
          ({ key }) => key === mutation.idempotency_key,
        );
        if (applied !== undefined) {
          if (applied.digest !== digest) throw new StorageFailure();
          const replayed = refreshSemanticReplay(current, mutation);
          if (replayed !== current) {
            await writeAtomicCanonicalJson(
              directory.path,
              RESOURCE_USAGE_FILE,
              replayed,
              directory.identity,
            );
          }
          return replayed.snapshot;
        }
        if (mutation.kind === "active-stop" && mutation.interval_key !== undefined &&
            (current.active_interval?.interval_key !== mutation.interval_key || current.active_interval.epoch_id !== mutation.epoch_id)) {
          return current.snapshot;
        }
        if (current.applied_observations.length >= MAX_OBSERVATIONS) {
          throw new StorageFailure();
        }
        const updated = applyMutation(current, mutation, digest);
        await writeAtomicCanonicalJson(
          directory.path,
          RESOURCE_USAGE_FILE,
          updated,
          directory.identity,
        );
        return updated.snapshot;
      });
    } catch (error) {
      throw asStorageFailure(error);
    }
  }
}

function applyMutation(
  current: TaskResourceUsageRecordV1,
  mutation: TaskResourceUsageMutationV1,
  digest: string,
): TaskResourceUsageRecordV1 {
  let activeInterval = current.active_interval;
  let firstRequest = current.first_request;
  let intervalKeys = [...current.interval_keys];
  let requests = [...current.requests];
  let snapshot = current.snapshot;
  let tokenApplicable = current.token_applicable_requests;
  let tokenReported = current.token_reported_requests;

  switch (mutation.kind) {
    case "planning-unavailable":
      snapshot = parseSnapshot({...snapshot, planning_measurements: "unavailable"});
      break;
    case "generation-request": {
      if (
        requests.length >= MAX_REQUESTS ||
        requests.some(({ request_key }) => request_key === mutation.request_key)
      ) {
        throw new StorageFailure();
      }
      requests.push(Object.freeze({
        epoch_id: mutation.epoch_id,
        monotonic_ms: mutation.monotonic_ms,
        request_key: mutation.request_key,
        response_epoch_id: null,
        response_monotonic_ms: null,
        token_applicable: mutation.token_applicable,
        usage_recorded: false,
        validated: false,
      }));
      const requestEvidence = Object.freeze({
        epoch_id: mutation.epoch_id,
        monotonic_ms: mutation.monotonic_ms,
        request_key: mutation.request_key,
      });
      if (
        firstRequest === null ||
        (firstRequest.epoch_id === requestEvidence.epoch_id &&
          compareFirstRequest(requestEvidence, firstRequest) < 0)
      ) {
        firstRequest = requestEvidence;
      }
      tokenApplicable = mutation.token_applicable
        ? safeAdd(tokenApplicable, 1)
        : tokenApplicable;
      snapshot = parseSnapshot({
        ...snapshot,
        first_response_ms: deriveFirstResponse(firstRequest, requests),
        generation_requests: safeAdd(snapshot.generation_requests, 1),
        ...(tokenApplicable === 0 ? {} : {
          token_reporting: tokenReported === tokenApplicable ? "complete" : "partial",
        }),
      });
      break;
    }
    case "generation-response": {
      const index = requests.findIndex(
        ({ request_key }) => request_key === mutation.request_key,
      );
      const request = requests[index];
      if (request === undefined || request.validated) throw new StorageFailure();
      if (!request.token_applicable && mutation.usage !== undefined) {
        throw new StorageFailure();
      }
      let inputTokens = snapshot.input_tokens;
      let outputTokens = snapshot.output_tokens;
      let usageRecorded = false;
      if (request.token_applicable && mutation.usage !== undefined) {
        inputTokens = safeAdd(inputTokens ?? 0, mutation.usage.input_tokens);
        outputTokens = safeAdd(outputTokens ?? 0, mutation.usage.output_tokens);
        tokenReported = safeAdd(tokenReported, 1);
        usageRecorded = true;
      }
      requests[index] = Object.freeze({
        ...request,
        ...(mutation.reported_model_id === undefined ? {} : { reported_model_id: mutation.reported_model_id }),
        response_epoch_id: mutation.epoch_id,
        response_monotonic_ms: mutation.monotonic_ms,
        usage_recorded: usageRecorded,
        validated: true,
      });
      snapshot = parseSnapshot({
        ...snapshot,
        first_response_ms: deriveFirstResponse(firstRequest, requests),
        ...(tokenApplicable === 0 ? {} : {
          input_tokens: tokenReported === 0 ? null : inputTokens ?? 0,
          output_tokens: tokenReported === 0 ? null : outputTokens ?? 0,
          token_reporting: tokenReported === tokenApplicable ? "complete" : "partial",
        }),
      });
      break;
    }
    case "active-start": {
      if (intervalKeys.includes(mutation.interval_key)) throw new StorageFailure();
      if (activeInterval !== null && activeInterval.epoch_id === mutation.epoch_id) {
        if (!mutation.resume_interrupted || mutation.monotonic_ms < activeInterval.monotonic_ms) throw new StorageFailure();
      }
      activeInterval = Object.freeze({
        epoch_id: mutation.epoch_id,
        interval_key: mutation.interval_key,
        monotonic_ms: mutation.monotonic_ms,
      });
      intervalKeys.push(mutation.interval_key);
      break;
    }
    case "active-stop": {
      if (activeInterval === null) {
        break;
      }
      if (activeInterval.epoch_id !== mutation.epoch_id) {
        activeInterval = null;
        break;
      }
      snapshot = parseSnapshot({
        ...snapshot,
        active_execution_ms: safeAdd(
          snapshot.active_execution_ms,
          safeDuration(activeInterval.monotonic_ms, mutation.monotonic_ms),
        ),
      });
      activeInterval = null;
      break;
    }
    case "cache": {
      if (mutation.eligible) {
        const eligible = safeAdd(snapshot.cache_eligible_lookups ?? 0, 1);
        const hits = safeAdd(snapshot.cache_hits ?? 0, mutation.hit ? 1 : 0);
        snapshot = parseSnapshot({
          ...snapshot,
          cache_eligible_lookups: eligible,
          cache_hits: hits,
        });
      }
      break;
    }
  }

  return freezeRecord({
    active_interval: activeInterval,
    applied_observations: [
      ...current.applied_observations,
      Object.freeze({ digest, key: mutation.idempotency_key }),
    ],
    first_request: firstRequest,
    interval_keys: intervalKeys,
    requests,
    schema_version: 1,
    snapshot,
    task_id: current.task_id,
    token_applicable_requests: tokenApplicable,
    token_reported_requests: tokenReported,
  });
}

function refreshSemanticReplay(
  current: TaskResourceUsageRecordV1,
  mutation: TaskResourceUsageMutationV1,
): TaskResourceUsageRecordV1 {
  if (
    mutation.kind !== "active-start" ||
    current.active_interval === null ||
    current.active_interval.interval_key !== mutation.interval_key ||
    current.active_interval.epoch_id === mutation.epoch_id
  ) {
    return current;
  }
  return freezeRecord({
    ...current,
    active_interval: Object.freeze({
      epoch_id: mutation.epoch_id,
      interval_key: mutation.interval_key,
      monotonic_ms: mutation.monotonic_ms,
    }),
  });
}

function deriveFirstRequest(
  requests: readonly GenerationRequestState[],
): FirstRequest | null {
  const origin = requests[0];
  if (origin === undefined) return null;
  let first: FirstRequest = {
    epoch_id: origin.epoch_id,
    monotonic_ms: origin.monotonic_ms,
    request_key: origin.request_key,
  };
  for (const request of requests) {
    if (request.epoch_id !== first.epoch_id) continue;
    const candidate: FirstRequest = {
      epoch_id: request.epoch_id,
      monotonic_ms: request.monotonic_ms,
      request_key: request.request_key,
    };
    if (compareFirstRequest(candidate, first) < 0) first = candidate;
  }
  return first;
}

function deriveFirstResponse(
  firstRequest: FirstRequest | null,
  requests: readonly GenerationRequestState[],
): number | null {
  if (firstRequest === null) return null;
  let firstResponse: number | null = null;
  for (const request of requests) {
    if (
      request.response_epoch_id !== firstRequest.epoch_id ||
      request.response_monotonic_ms === null
    ) {
      continue;
    }
    const duration = safeDuration(
      firstRequest.monotonic_ms,
      request.response_monotonic_ms,
    );
    firstResponse = firstResponse === null ? duration : Math.min(firstResponse, duration);
  }
  return firstResponse;
}

function compareFirstRequest(left: FirstRequest, right: FirstRequest): number {
  if (left.monotonic_ms !== right.monotonic_ms) {
    return left.monotonic_ms < right.monotonic_ms ? -1 : 1;
  }
  return compareText(left.request_key, right.request_key);
}

function sameFirstRequest(
  left: FirstRequest | null,
  right: FirstRequest | null,
): boolean {
  return left === null || right === null
    ? left === right
    : left.epoch_id === right.epoch_id &&
      left.monotonic_ms === right.monotonic_ms &&
      left.request_key === right.request_key;
}

function emptyRecord(taskId: TaskId): TaskResourceUsageRecordV1 {
  return freezeRecord({
    active_interval: null,
    applied_observations: [],
    first_request: null,
    interval_keys: [],
    requests: [],
    schema_version: 1,
    snapshot: parseSnapshot({
      active_execution_ms: 0,
      cache_eligible_lookups: null,
      cache_hits: null,
      first_response_ms: null,
      generation_requests: 0,
      input_tokens: null,
      output_tokens: null,
      schema_version: 1,
      token_reporting: "not_applicable",
    }),
    task_id: taskId,
    token_applicable_requests: 0,
    token_reported_requests: 0,
  });
}

function parseRecord(value: unknown): TaskResourceUsageRecordV1 {
  if (!isPlainObject(value) || !hasExactKeys(value, [
    "active_interval",
    "applied_observations",
    "first_request",
    "interval_keys",
    "requests",
    "schema_version",
    "snapshot",
    "task_id",
    "token_applicable_requests",
    "token_reported_requests",
  ])) throw new StorageFailure();
  if (
    value.schema_version !== 1 ||
    !Array.isArray(value.applied_observations) ||
    value.applied_observations.length > MAX_OBSERVATIONS ||
    !Array.isArray(value.requests) ||
    value.requests.length > MAX_REQUESTS ||
    !Array.isArray(value.interval_keys) ||
    value.interval_keys.length > MAX_OBSERVATIONS
  ) throw new StorageFailure();
  const record = freezeRecord({
    active_interval: value.active_interval === null
      ? null
      : parseActiveInterval(value.active_interval),
    applied_observations: value.applied_observations.map(parseApplied),
    first_request: value.first_request === null
      ? null
      : parseFirstRequest(value.first_request),
    interval_keys: value.interval_keys.map(parseIntervalKey),
    requests: value.requests.map(parseRequest),
    schema_version: 1,
    snapshot: parseSnapshot(value.snapshot),
    task_id: parseTaskId(value.task_id),
    token_applicable_requests: parseCounter(value.token_applicable_requests),
    token_reported_requests: parseCounter(value.token_reported_requests),
  });
  validateRecord(record);
  return record;
}

function validateRecord(record: TaskResourceUsageRecordV1): void {
  const expectedFirstRequest = deriveFirstRequest(record.requests);
  const expectedFirstResponse = deriveFirstResponse(
    expectedFirstRequest,
    record.requests,
  );
  if (
    new Set(record.applied_observations.map(({ key }) => key)).size !==
      record.applied_observations.length ||
    new Set(record.requests.map(({ request_key }) => request_key)).size !==
      record.requests.length ||
    new Set(record.interval_keys).size !== record.interval_keys.length ||
    record.token_reported_requests > record.token_applicable_requests ||
    record.snapshot.generation_requests !== record.requests.length ||
    ((record.requests.length === 0) !== (record.first_request === null)) ||
    !sameFirstRequest(record.first_request, expectedFirstRequest) ||
    record.snapshot.first_response_ms !== expectedFirstResponse ||
    record.token_applicable_requests !== record.requests.filter(
      ({ token_applicable }) => token_applicable,
    ).length ||
    record.token_reported_requests !== record.requests.filter(
      ({ usage_recorded }) => usage_recorded,
    ).length ||
    (record.token_reported_requests === 0 &&
      (record.snapshot.input_tokens !== null || record.snapshot.output_tokens !== null)) ||
    (record.token_reported_requests > 0 &&
      (record.snapshot.input_tokens === null || record.snapshot.output_tokens === null)) ||
    (record.active_interval !== null &&
      !record.interval_keys.includes(record.active_interval.interval_key))
  ) throw new StorageFailure();
  const expectedReporting = record.token_applicable_requests === 0
    ? "not_applicable"
    : record.token_reported_requests === record.token_applicable_requests
    ? "complete"
    : "partial";
  if (record.snapshot.token_reporting !== expectedReporting) throw new StorageFailure();
}

function parseMutation(value: unknown): TaskResourceUsageMutationV1 {
  if (!isPlainObject(value) || typeof value.kind !== "string") throw new StorageFailure();
  const idempotencyKey = parsePattern(value.idempotency_key, OBSERVATION_KEY);
  switch (value.kind) {
    case "planning-unavailable":
      if (!hasExactKeys(value, ["idempotency_key", "kind"])) throw new StorageFailure();
      return Object.freeze({idempotency_key: idempotencyKey, kind: "planning-unavailable"});
    case "generation-request":
      if (!hasExactKeys(value, [
        "epoch_id", "idempotency_key", "kind", "monotonic_ms", "request_key",
        "token_applicable",
      ]) || typeof value.token_applicable !== "boolean") throw new StorageFailure();
      return Object.freeze({
        epoch_id: parsePattern(value.epoch_id, EPOCH_ID),
        idempotency_key: idempotencyKey,
        kind: "generation-request",
        monotonic_ms: parseCounter(value.monotonic_ms),
        request_key: parsePattern(value.request_key, REQUEST_KEY),
        token_applicable: value.token_applicable,
      });
    case "generation-response": {
      const hasUsage = Object.prototype.hasOwnProperty.call(value, "usage");
      const reportedModel = reportedModelIdSchema.parse(value.reported_model_id);
      if (!hasExactKeys(value, [
        "epoch_id", "idempotency_key", "kind", "monotonic_ms", "request_key",
        ...("reported_model_id" in value ? ["reported_model_id"] : []),
        ...(hasUsage ? ["usage"] : []),
      ])) throw new StorageFailure();
      return Object.freeze({
        epoch_id: parsePattern(value.epoch_id, EPOCH_ID),
        idempotency_key: idempotencyKey,
        kind: "generation-response",
        monotonic_ms: parseCounter(value.monotonic_ms),
        request_key: parsePattern(value.request_key, REQUEST_KEY),
        ...(reportedModel === undefined ? {} : { reported_model_id: reportedModel }),
        ...(hasUsage ? { usage: parseUsage(value.usage) } : {}),
      });
    }
    case "active-start": {
      const hasResume = "resume_interrupted" in value;
      if (!hasExactKeys(value, [
        "epoch_id", "idempotency_key", "interval_key", "kind", "monotonic_ms",
        ...(hasResume ? ["resume_interrupted"] : []),
      ]) || hasResume && value.resume_interrupted !== true) throw new StorageFailure();
      return Object.freeze({
        epoch_id: parsePattern(value.epoch_id, EPOCH_ID),
        idempotency_key: idempotencyKey,
        interval_key: parsePattern(value.interval_key, INTERVAL_KEY),
        kind: "active-start",
        monotonic_ms: parseCounter(value.monotonic_ms),
        ...(hasResume ? { resume_interrupted: true as const } : {}),
      });
    }
    case "active-stop": {
      const hasInterval = "interval_key" in value;
      if (!hasExactKeys(value, [
        "epoch_id", "idempotency_key", "kind", "monotonic_ms",
        ...(hasInterval ? ["interval_key"] : []),
      ])) throw new StorageFailure();
      return Object.freeze({
        epoch_id: parsePattern(value.epoch_id, EPOCH_ID),
        idempotency_key: idempotencyKey,
        ...(hasInterval ? { interval_key: parsePattern(value.interval_key, INTERVAL_KEY) } : {}),
        kind: "active-stop",
        monotonic_ms: parseCounter(value.monotonic_ms),
      });
    }
    case "cache":
      if (value.eligible === false && hasExactKeys(value, [
        "eligible", "idempotency_key", "kind",
      ])) {
        return Object.freeze({ eligible: false, idempotency_key: idempotencyKey, kind: "cache" });
      }
      if (
        value.eligible === true &&
        typeof value.hit === "boolean" &&
        hasExactKeys(value, ["eligible", "hit", "idempotency_key", "kind"])
      ) {
        return Object.freeze({
          eligible: true,
          hit: value.hit,
          idempotency_key: idempotencyKey,
          kind: "cache",
        });
      }
      throw new StorageFailure();
    default:
      throw new StorageFailure();
  }
}

function parseApplied(value: unknown): AppliedObservation {
  if (!isPlainObject(value) || !hasExactKeys(value, ["digest", "key"])) {
    throw new StorageFailure();
  }
  return Object.freeze({
    digest: parsePattern(value.digest, /^[a-f0-9]{64}$/u),
    key: parsePattern(value.key, OBSERVATION_KEY),
  });
}

function parseActiveInterval(value: unknown): ActiveInterval {
  if (!isPlainObject(value) || !hasExactKeys(value, [
    "epoch_id", "interval_key", "monotonic_ms",
  ])) throw new StorageFailure();
  return Object.freeze({
    epoch_id: parsePattern(value.epoch_id, EPOCH_ID),
    interval_key: parsePattern(value.interval_key, INTERVAL_KEY),
    monotonic_ms: parseCounter(value.monotonic_ms),
  });
}

function parseFirstRequest(value: unknown): FirstRequest {
  if (!isPlainObject(value) || !hasExactKeys(value, [
    "epoch_id", "monotonic_ms", "request_key",
  ])) {
    throw new StorageFailure();
  }
  return Object.freeze({
    epoch_id: parsePattern(value.epoch_id, EPOCH_ID),
    monotonic_ms: parseCounter(value.monotonic_ms),
    request_key: parsePattern(value.request_key, REQUEST_KEY),
  });
}

function parseRequest(value: unknown): GenerationRequestState {
  if (!isPlainObject(value) || !hasExactKeys(value, [
    "epoch_id", "monotonic_ms", "request_key", "response_epoch_id",
    "response_monotonic_ms", "token_applicable", "usage_recorded", "validated",
    ...("reported_model_id" in value ? ["reported_model_id"] : []),
  ]) ||
    typeof value.token_applicable !== "boolean" ||
    typeof value.usage_recorded !== "boolean" ||
    typeof value.validated !== "boolean"
  ) throw new StorageFailure();
  const epochId = parsePattern(value.epoch_id, EPOCH_ID);
  const monotonicMs = parseCounter(value.monotonic_ms);
  const reportedModel = reportedModelIdSchema.parse(value.reported_model_id);
  const responseEpochId = value.response_epoch_id === null
    ? null
    : parsePattern(value.response_epoch_id, EPOCH_ID);
  const responseMonotonicMs = value.response_monotonic_ms === null
    ? null
    : parseCounter(value.response_monotonic_ms);
  if (
    (responseEpochId === null) !== (responseMonotonicMs === null) ||
    value.validated !== (responseEpochId !== null) ||
    (value.usage_recorded && (!value.validated || !value.token_applicable)) ||
    (responseEpochId === epochId &&
      responseMonotonicMs !== null && responseMonotonicMs < monotonicMs)
  ) {
    throw new StorageFailure();
  }
  return Object.freeze({
    epoch_id: epochId,
    monotonic_ms: monotonicMs,
    request_key: parsePattern(value.request_key, REQUEST_KEY),
    ...(reportedModel === undefined ? {} : { reported_model_id: reportedModel }),
    response_epoch_id: responseEpochId,
    response_monotonic_ms: responseMonotonicMs,
    token_applicable: value.token_applicable,
    usage_recorded: value.usage_recorded,
    validated: value.validated,
  });
}

function parseUsage(value: unknown): UsageTokenObservation {
  if (!isPlainObject(value) || !hasExactKeys(value, ["input_tokens", "output_tokens"])) {
    throw new StorageFailure();
  }
  return Object.freeze({
    input_tokens: parseCounter(value.input_tokens),
    output_tokens: parseCounter(value.output_tokens),
  });
}

function parseSnapshot(value: unknown): TaskResourceUsageV1 {
  const result = taskResourceUsageSchema.safeParse(value);
  if (!result.success) throw new StorageFailure();
  return Object.freeze(result.data);
}

function parseTaskId(value: unknown): TaskId {
  const result = taskIdSchema.safeParse(value);
  if (!result.success) throw new StorageFailure();
  return result.data;
}

function parseCounter(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new StorageFailure();
  }
  return value;
}

function parseIntervalKey(value: unknown): string {
  return parsePattern(value, INTERVAL_KEY);
}

function parsePattern(value: unknown, pattern: RegExp): string {
  if (typeof value !== "string" || !pattern.test(value)) throw new StorageFailure();
  return value;
}

function safeAdd(left: number, right: number): number {
  const result = left + right;
  if (!Number.isSafeInteger(result) || result < 0) throw new StorageFailure();
  return result;
}

function safeDuration(start: number, end: number): number {
  if (end < start) throw new StorageFailure();
  return safeAdd(end, -start);
}

function mutationDigest(mutation: TaskResourceUsageMutationV1): string {
  const semantic = (() => {
    switch (mutation.kind) {
      case "generation-request":
        return {
          kind: mutation.kind,
          request_key: mutation.request_key,
          token_applicable: mutation.token_applicable,
        };
      case "generation-response":
        return {
          kind: mutation.kind,
          request_key: mutation.request_key,
          ...(mutation.usage === undefined ? {} : { usage: mutation.usage }),
        };
      case "active-start":
        return { interval_key: mutation.interval_key, kind: mutation.kind, ...(mutation.resume_interrupted ? { resume_interrupted: true } : {}) };
      case "planning-unavailable":
        return { kind: mutation.kind };
      case "active-stop":
        return { kind: mutation.kind, ...(mutation.interval_key === undefined ? {} : { interval_key: mutation.interval_key }) };
      case "cache":
        return mutation.eligible
          ? { eligible: true, hit: mutation.hit, kind: mutation.kind }
          : { eligible: false, kind: mutation.kind };
    }
  })();
  return createHash("sha256").update(JSON.stringify(semantic), "utf8").digest("hex");
}

function freezeRecord(value: TaskResourceUsageRecordV1): TaskResourceUsageRecordV1 {
  return Object.freeze({
    ...value,
    applied_observations: Object.freeze([...value.applied_observations]),
    interval_keys: Object.freeze([...value.interval_keys]),
    requests: Object.freeze([...value.requests]),
    snapshot: Object.freeze(value.snapshot),
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort(compareText);
  const sorted = [...expected].sort(compareText);
  return actual.length === sorted.length &&
    actual.every((key, index) => key === sorted[index]);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

async function removeUsage(
  directory: string,
  expectedDirectory: Parameters<typeof withDirectoryGuard>[2],
): Promise<boolean> {
  const path = join(directory, RESOURCE_USAGE_FILE);
  let handle: FileHandle | undefined;
  try {
    return await withDirectoryGuard(directory, async (guard) => {
      let before: Awaited<ReturnType<typeof lstat>>;
      try {
        await guard.assertStable();
        before = await lstat(path);
      } catch (error) {
        if (errorCode(error) === "ENOENT") {
          await guard.assertStable();
          return false;
        }
        throw error;
      }
      if (before.isSymbolicLink() || !before.isFile() || before.nlink !== 1) {
        throw new StorageFailure();
      }
      handle = await open(path, constants.O_RDONLY | noFollowFlag());
      await guard.assertStable();
      const opened = await handle.stat();
      const afterOpen = await lstat(path);
      if (
        !opened.isFile() || opened.nlink !== 1 ||
        afterOpen.isSymbolicLink() || !afterOpen.isFile() || afterOpen.nlink !== 1 ||
        opened.dev !== before.dev || opened.ino !== before.ino ||
        afterOpen.dev !== before.dev || afterOpen.ino !== before.ino
      ) throw new StorageFailure();
      await handle.close();
      handle = undefined;
      await guard.assertStable();
      const beforeUnlink = await lstat(path);
      if (
        beforeUnlink.isSymbolicLink() || !beforeUnlink.isFile() ||
        beforeUnlink.nlink !== 1 || beforeUnlink.dev !== before.dev ||
        beforeUnlink.ino !== before.ino
      ) throw new StorageFailure();
      await unlink(path);
      await guard.sync();
      return true;
    }, expectedDirectory);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    throw asStorageFailure(error);
  }
}
