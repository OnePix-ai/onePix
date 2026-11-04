import { z } from "zod";
import {
  ProviderOperationError,
  modelDescriptorSchema,
  safeProviderProfileV4Schema,
  providerSnapshotIdSchema,
  textEmbeddingBatchV1Schema,
  type ModelDescriptor,
  type ProviderFailureCode,
  type ProviderFailurePhase,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type TextEmbeddingPort,
} from "@onepix/model-ports";

import { assertProfileMatchesTemplate } from "../catalog/profile-template.js";
import { canonicalProviderJson } from "../core/canonical-json.js";
import { createProviderFailure } from "../core/failure.js";
import { parseBoundedProviderJson } from "../core/provider-json.js";
import type {
  ProviderConcurrencyRegistry,
  ProviderSemaphoreClock,
} from "../core/semaphore.js";
import type {
  ProviderHttpRequestInput,
  ProviderHttpResponse,
} from "../http/contracts.js";

export interface ArkAgentPlanEmbeddingDependencies {
  readonly clock: ProviderSemaphoreClock;
  readonly concurrency: ProviderConcurrencyRegistry;
  readonly snapshot_id: ProviderSnapshotId;
  readonly http: {
    request(
      input: ProviderHttpRequestInput,
      signal: AbortSignal,
    ): Promise<ProviderHttpResponse>;
  };
}

const dimensions = 1024;
const responseSchema = z.object({
  model: z.enum([
    "doubao-embedding-vision",
    "doubao-embedding-vision-251215",
  ]).optional(),
  object: z.literal("list").optional(),
  data: z.object({
    object: z.literal("embedding").optional(),
    embedding: z.array(z.number().finite()).length(dimensions),
  }).passthrough(),
}).passthrough();

export class ArkAgentPlanEmbeddingAdapter implements TextEmbeddingPort {
  readonly #profile: SafeProviderProfileV4;
  readonly #model: ModelDescriptor;
  readonly #dependencies: ArkAgentPlanEmbeddingDependencies;

  constructor(
    rawProfile: unknown,
    rawModel: ModelDescriptor,
    dependencies: ArkAgentPlanEmbeddingDependencies,
  ) {
    const profile = assertProfileMatchesTemplate(
      safeProviderProfileV4Schema.parse(rawProfile),
    ),
      model = modelDescriptorSchema.parse(rawModel);
    if (
      profile.provider_id !== "volcengine-agent-plan" ||
      profile.adapter.id !== "volcengine-agent-plan" ||
      !profile.enabled ||
      !profile.credential_ref ||
      model.model_id !== "doubao-embedding-vision" ||
      !model.verified ||
      canonicalProviderJson(model.capabilities) !== '["embedding"]' ||
      !profile.models.some(entry =>
        canonicalProviderJson(entry) === canonicalProviderJson(model)
      )
    ) {
      throw new TypeError("Invalid Plan embedding configuration");
    }
    this.#profile = profile;
    this.#model = model;
    this.#dependencies = Object.freeze({
      ...dependencies,
      snapshot_id: providerSnapshotIdSchema.parse(dependencies.snapshot_id),
    });
  }

  async embed(
    texts: readonly string[],
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly (readonly number[])[]> {
    const correlation = `correlation_${
      crypto.randomUUID().replaceAll("-", "").slice(0, 26)
    }`;
    const input = textEmbeddingBatchV1Schema.safeParse({
      schema_version: 1,
      texts,
    });
    if (
      !input.success ||
      options.signal !== undefined && !(options.signal instanceof AbortSignal)
    ) {
      throw this.#failure("CONFIG_INVALID", correlation, "configure");
    }
    const parent = options.signal ?? new AbortController().signal,
      controller = new AbortController(),
      { clock } = this.#dependencies;
    const deadline = clock.now() + this.#profile.limits.total_timeout_ms;
    if (!Number.isSafeInteger(deadline)) {
      throw this.#failure("CONFIG_INVALID", correlation, "configure");
    }

    let stopped: "CANCELLED" | "TIMEOUT" | undefined;
    const stopPromise = Promise.withResolvers<never>();
    void stopPromise.promise.catch(() => undefined);
    const stop = (code: "CANCELLED" | "TIMEOUT") => {
      if (stopped) return;
      stopped = code;
      controller.abort();
      stopPromise.reject(this.#failure(code, correlation, "connect"));
    };
    const abort = () => stop("CANCELLED");
    parent.addEventListener("abort", abort, { once: true });
    const check = () => {
      if (parent.aborted) {
        stop("CANCELLED");
      } else if (clock.now() >= deadline) {
        stop("TIMEOUT");
      }
      if (stopped) {
        throw this.#failure(stopped, correlation, "connect");
      }
    };
    const timer = clock.setTimeout(
      () => stop("TIMEOUT"),
      Math.max(0, deadline - clock.now()),
    );

    try {
      check();
      return await this.#dependencies.concurrency.run(
        `${this.#dependencies.snapshot_id}:${this.#profile.profile_id}:embedding`,
        this.#profile.limits.concurrency,
        { signal: controller.signal, deadline_at_ms: deadline },
        async () => {
          const vectors: (readonly number[])[] = [];
          for (const text of input.data.texts) {
            check();
            const remaining = deadline - clock.now();
            const response = await Promise.race([
              Promise.resolve().then(() => {
                check();
                return this.#dependencies.http.request({
                  origin: "https://ark.cn-beijing.volces.com",
                  path: "/api/plan/v3/embeddings/multimodal",
                  method: "POST",
                  operation: "non-idempotent-submit",
                  redirectPolicy: "reject",
                  proxy: null,
                  credential: {
                    credential_ref: this.#profile.credential_ref!,
                    placements: [{ kind: "bearer" }],
                    purpose: {
                      kind: "provider-http",
                      authorization: "bearer",
                      provider_id: this.#profile.provider_id,
                      profile_id: this.#profile.profile_id,
                    },
                  },
                  headers: {
                    accept: "application/json",
                    "content-type": "application/json",
                  },
                  json: {
                    model: this.#model.model_id,
                    dimensions,
                    encoding_format: "float",
                    input: [{ type: "text", text }],
                  },
                  limits: {
                    connect_timeout_ms: Math.min(
                      remaining,
                      this.#profile.limits.connect_timeout_ms,
                    ),
                    first_byte_timeout_ms: Math.min(
                      remaining,
                      this.#profile.limits.first_byte_timeout_ms,
                    ),
                    idle_timeout_ms: Math.min(
                      remaining,
                      this.#profile.limits.idle_timeout_ms,
                    ),
                    total_timeout_ms: remaining,
                  },
                }, controller.signal);
              }),
              stopPromise.promise,
            ]);
            check();
            if (response.status < 200 || response.status >= 300) {
              throw this.#failure(
                response.status === 401
                  ? "AUTHENTICATION_FAILED"
                  : response.status === 403
                    ? "PERMISSION_DENIED"
                    : response.status === 429
                      ? "RATE_LIMITED"
                      : response.status >= 500
                        ? "UPSTREAM_UNAVAILABLE"
                        : "UPSTREAM_REJECTED",
                correlation,
                "submit",
              );
            }
            let vector: number[];
            try {
              vector = responseSchema.parse(
                parseBoundedProviderJson(response.body),
              ).data.embedding;
              const norm = vector.reduce(
                (sum, value) => sum + value * value,
                0,
              );
              if (!Number.isFinite(norm) || norm === 0) {
                throw new TypeError();
              }
            } catch {
              throw this.#failure("OUTPUT_INVALID", correlation, "decode");
            }
            vectors.push(Object.freeze([...vector]));
          }
          check();
          return Object.freeze(vectors);
        },
      );
    } catch (error) {
      if (stopped) {
        throw this.#failure(stopped, correlation, "connect");
      }
      if (error instanceof ProviderOperationError) {
        if (
          error.failure.adapter.id === this.#profile.adapter.id &&
          error.failure.model_id === this.#model.model_id &&
          error.failure.correlation_id === correlation
        ) {
          throw error;
        }
        const code: ProviderFailureCode = [
          "CANCELLED",
          "TIMEOUT",
          "NETWORK_UNAVAILABLE",
          "AUTHENTICATION_FAILED",
          "PERMISSION_DENIED",
        ].includes(error.failure.code)
          ? error.failure.code
          : "SUBMISSION_UNKNOWN";
        throw this.#failure(code, correlation, "submit");
      }
      throw this.#failure("SUBMISSION_UNKNOWN", correlation, "submit");
    } finally {
      clock.clearTimeout(timer);
      parent.removeEventListener("abort", abort);
    }
  }

  #failure(
    code: ProviderFailureCode,
    correlation_id: string,
    phase: ProviderFailurePhase,
  ): ProviderOperationError {
    return new ProviderOperationError(createProviderFailure({
      adapter: this.#profile.adapter,
      provider_id: this.#profile.provider_id,
      model_id: this.#model.model_id,
      correlation_id,
      code,
      phase,
      retryable: false,
      detail: "Ark Agent Plan embedding operation failed",
    }));
  }
}
