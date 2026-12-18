import { ProviderEndpointPolicy, ProviderHttpTransport } from "@onepix/provider-adapters/node";
import { withProviderHttpTransportRequestExecutor } from "../src/internal/provider-http-transport-test-seam.js";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import * as api from "@onepix/provider-adapters";
import { ProviderOperationError, type SafeProviderProfileV4 } from "@onepix/model-ports";
import { createProviderMediaHttpBoundary } from "@onepix/provider-adapters/node/utility-media-http-boundary";
const a = api as unknown as Record<string, any>;
const task_id = "task_01j00000000000000000000000";
const profile_id = "provider_profile_01j00000000000000000000000";
const modelId = "wavespeed-ai/longcat-avatar-1.5/multi";
const response = (body: unknown, status = 200, headers = {}) => ({
  body: new TextEncoder().encode(JSON.stringify(body)),
  status,
  headers
});
const state = (status: string, outputs: unknown[] = ["https://static.wavespeed.ai/video.mp4"], overrides = {}) => response({
  code: 200,
  data: {
    id: "pred_multi_01",
    model: modelId,
    status,
    outputs,
    ...overrides
  }
});
function wav(seconds = 8, rate = 8000) {
  const b = new Uint8Array(44 + seconds * rate * 2),
    v = new DataView(b.buffer);
  for (const [offset, text] of [[0, "RIFF"], [8, "WAVE"], [12, "fmt "], [36, "data"]] as const) b.set(new TextEncoder().encode(text), offset);
  v.setUint32(4, b.length - 8, true);
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  v.setUint32(40, b.length - 44, true);
  return b;
}
function harness(options: {
  modelId?: string;
  states?: any[];
  invalidWav?: boolean;
  rightSeconds?: number;
  cancelPoll?: boolean;
  submit?: any;
  resourceSize?: number | undefined;
  pollModel?: string;
  balance?: any;
  enabled?: boolean;
} = {}) {
  const selected = options.modelId ?? modelId;
  const template = a.waveSpeedTemplate();
  const profile: SafeProviderProfileV4 = {
    ...template.profile_defaults,
    alias: "wavespeed",
    config: {},
    display_name: "WaveSpeed",
    enabled: options.enabled ?? true,
    credential_ref: "credential_01j00000000000000000000000",
    profile_id,
    provider_id: "wavespeed",
    template_id: "wavespeed",
    template_version: 1
  };
  const snapshot = api.createProviderConfigSnapshot({
    schema_version: 6,
    revision: 1,
    profiles: [profile],
    defaults: {},
    agent_defaults: {}
  });
  let document: any;
  const store = new api.DefaultDirectMediaTaskBindingStore({
    load: async () => document,
    update: async transform => {
      document = structuredClone(transform(document));
    }
  }, {
    isDurable: async () => true
  });
  const boundary = createProviderMediaHttpBoundary();
  const mediaRequests: any[] = [];
  const materializations: any[] = [];
  const controller = new AbortController();
  let now = Date.parse("2026-11-05T01:00:00Z");
  const clock = {
    now: () => now,
    setTimeout: () => 1,
    clearTimeout: () => {}
  };
  const bytes = [Uint8Array.of(137, 80, 78, 71), options.invalidWav ? Uint8Array.of(1, 2) : wav(), wav(options.rightSeconds ?? 8)];
  const names = ["scene.png", "left.wav", "right.wav"];
  const inputs = ["first_frame", "driving_audio_left", "driving_audio_right"].map((kind, i) => ({
    kind,
    resource: {
      schema_version: 1,
      task_id,
      id: `res_01j0000000000000000000000${i}`,
      digest: createHash("sha256").update(bytes[i]!).digest("hex")
    }
  }));
  const resources = {
    async resolve(input: any) {
      const i = inputs.findIndex(x => x.resource.id === input.resource.id);
      const data = bytes[i]!;
      const content_type = i === 0 ? "image/png" : "audio/wav",
        filename = names[i]!,
        size = options.resourceSize ?? data.length;
      return {
        content_type,
        filename,
        size,
        grant: boundary.grantIssuer.issue({
          byte_length: size,
          content_type,
          filename,
          kind: i === 0 ? "image" : "audio",
          async *open() {
            yield data;
          }
        })
      };
    }
  };
  const states = options.states?.slice() ?? [state("processing", [], {
    model: selected
  }), state("completed", undefined, {
    model: selected
  })];
  const media = {
    async request(input: any) {
      mediaRequests.push(input);
      if (input.waveSpeedUpload) return response({}, 204);
      if (input.path === "/api/v3/media/uploads") return response({
        code: 200,
        data: {
          type: input.json.content_type.startsWith("image/") ? "image" : "audio",
          download_url: `https://static.wavespeed.ai/${input.json.filename}`,
          filename: "renamed",
          size: input.json.size,
          upload: {
            method: "PUT",
            url: "https://storage.example/object?sig=x",
            headers: {
              "Content-Type": input.json.content_type
            },
            expires_at: "2026-11-05T01:05:00Z"
          }
        }
      });
      if (input.path === "/api/v3/balance") return options.balance ?? response({
        code: 200,
        data: {
          balance: 0
        }
      });
      if (input.method === "POST") {
        if (options.submit instanceof Error) throw options.submit;
        return options.submit ?? response({
          code: 200,
          data: {
            id: "pred_multi_01",
            model: selected,
            status: "created"
          }
        });
      }
      if (options.cancelPoll) controller.abort();
      return states.shift() ?? state("completed");
    }
  };
  const sleeps: number[] = [];
  const dependencies = {
    upload_authority: profile.enabled ? boundary.issueWaveSpeedUploadAuthority(profile, snapshot) : undefined,
    clock,
    resources,
    media,
    snapshot,
    store,
    observe_failure: async ({
      recovery
    }: any) => ({
      kind: "safe-failure",
      task_id: recovery.identity.task_id,
      digest: "f".repeat(64)
    }),
    poll_interval_ms: 2000,
    sleeper: {
      async sleep(delay: number) {
        sleeps.push(delay);
        now += delay;
      }
    },
    materializer: {
      async materialize(input: any) {
        materializations.push(input);
        return api.directMediaMaterializedResultSchema.parse({
          kind: "video",
          artifact: {
            schema_version: 1,
            digest: "a".repeat(64),
            id: "art_01j00000000000000000000000",
            kind: "video",
            task_id
          },
          mime_type: "video/mp4",
          task_id,
          width: 854,
          height: 480,
          duration_seconds: 7.9
        });
      }
    }
  };
  const model = profile.models.find(x => x.model_id === selected)!;
  const request = {
    task_id,
    correlation_id: "correlation_01j00000000000000000000000",
    selection: {
      profile_id,
      provider_id: "wavespeed",
      model_id: selected
    },
    width: 1280,
    height: 720,
    prompt: "two speakers",
    parameters: {
      duration_seconds: 8,
      resolution: "720p",
      seed: 7
    },
    inputs
  };
  const build = (recovery?: any) => {
    expect(typeof a.createWaveSpeedBindings).toBe("function");
    expect(typeof a.WaveSpeedAvatarAdapter).toBe("function");
    const bindings = a.createWaveSpeedBindings(profile);
    const adapter = new a.WaveSpeedAvatarAdapter(profile, model, bindings.find((x: any) => x.protocol.model_id === selected), {
      ...dependencies,
      concurrency: new api.ProviderConcurrencyRegistry(clock),
      ...(recovery ? {
        recovery
      } : {})
    });
    return {
      downloadAccepted: (signal: AbortSignal) => adapter.downloadAccepted(signal),
      generate: (request: any, signal: AbortSignal) => store.withOutputHandoff({
        task_id,
        call_id: `provider_${"a".repeat(48)}`,
        request_digest: createHash("sha256").update(api.canonicalProviderJson(request)).digest("hex"),
        provider_snapshot_digest: createHash("sha256").update(api.canonicalProviderJson(snapshot)).digest("hex")
      }, () => adapter.generate(request, signal))
    };
  };
  return {
    build,
    request,
    sleeps,
    profile,
    dependencies,
    mediaRequests,
    materializations,
    controller,
    document: () => document
  };
}
describe("WaveSpeed avatar deterministic async integration", () => {
  it("does not advertise a cross-task materialization as a failed download", async () => {
    const h = harness({states: [state("completed")]});
    const materialize = h.dependencies.materializer.materialize;
    h.dependencies.materializer.materialize = async input => ({...await materialize(input), task_id: "another_task"});
    await expect(h.build().generate(h.request, h.controller.signal)).rejects.toMatchObject({failure: {code: "OUTPUT_INVALID"}});
    expect(h.document().bindings[0]).not.toHaveProperty("download_failed");
  });

  it("downloads an accepted cloud task without another upload, submit or binding transition", async () => {
    const h = harness({states: [state("completed"), state("completed", ["https://static.wavespeed.ai/fresh.mp4"])]});
    const materialize = h.dependencies.materializer.materialize;
    h.dependencies.materializer.materialize = async () => { throw new Error("interrupted transfer"); };
    await expect(h.build().generate(h.request, h.controller.signal)).rejects.toMatchObject({failure: {code: "DOWNLOAD_FAILED"}});
    const recovery = h.document().bindings[0];
    expect(recovery).toMatchObject({state: "polling", download_failed: true});
    const before = h.mediaRequests.length;
    h.dependencies.materializer.materialize = materialize;
    await expect(h.build(recovery).downloadAccepted(h.controller.signal)).resolves.toMatchObject({
      task_id, kind: "video", artifact: {task_id},
    });
    expect(h.mediaRequests.slice(before)).toMatchObject([{method: "GET", path: "/api/v3/predictions/pred_multi_01/result"}]);
    expect(h.materializations).toMatchObject([{source: {url: "https://static.wavespeed.ai/fresh.mp4"}}]);
    expect(h.document().bindings).toEqual([recovery]);
  });

  it.each([modelId, "wavespeed-ai/infinitetalk/multi"])("uploads three native resources then submits %s only once with exact roles and wire fields", async selected => {
    const h = harness({
      modelId: selected
    });
    const result = await h.build().generate({
      ...h.request,
      inputs: [h.request.inputs[2], h.request.inputs[0], h.request.inputs[1]]
    }, h.controller.signal);
    const submit = h.mediaRequests.filter(x => x.path === `/api/v3/${selected}`);
    expect(submit).toHaveLength(1);
    expect(submit[0].json).toEqual({
      image: "https://static.wavespeed.ai/scene.png",
      left_audio: "https://static.wavespeed.ai/left.wav",
      right_audio: "https://static.wavespeed.ai/right.wav",
      prompt: "two speakers",
      resolution: "720p",
      order: "meanwhile",
      seed: 7
    });
    expect(h.mediaRequests.filter(x => x.waveSpeedUpload)).toHaveLength(3);
    expect(result).toMatchObject({
      duration_seconds: 7.9,
      width: 854,
      height: 480
    });
    expect(result).not.toHaveProperty("fps");
    expect(h.document().bindings[0].state).toBe("completed");
    expect(h.document().reservations ?? []).toHaveLength(0);
  });
  it("delivers and persists the actual model when the backend aliases its submit and poll receipts", async () => {
    const h = harness({
      submit: state("created", [], {model: "backend-submit"}),
      states: [state("completed", undefined, {model: "backend-poll", timings: {queue_ms: 56}})],
    });
    const result = await h.build().generate(h.request, h.controller.signal);
    expect(result).toMatchObject({ reported_model_id: "backend-poll" });
    expect(h.document().bindings[0].output.reported_model_id).toBe("backend-poll");
    expect(h.mediaRequests.filter(req => req.path === `/api/v3/${modelId}`)).toHaveLength(1);
  });
  it.each(["missing-right", "single-track", "overlong", "invalid-wav", "unequal-tracks", "oversize"])("rejects %s before upload or paid submit", async mode => {
    const h = harness({
      invalidWav: mode === "invalid-wav",
      rightSeconds: mode === "unequal-tracks" ? 7 : 8,
      resourceSize: mode === "oversize" ? 21 * 1024 * 1024 : undefined
    });
    const request = structuredClone(h.request);
    if (mode === "missing-right") request.inputs.pop();
    if (mode === "single-track") request.inputs[1]!.kind = "driving_audio";
    if (mode === "overlong") request.parameters.duration_seconds = 65;
    await expect(h.build().generate(request, h.controller.signal)).rejects.toMatchObject({
      failure: {
        code: "CONFIG_INVALID"
      }
    });
    expect(h.mediaRequests).toHaveLength(0);
  });
  it.each(["failed", "cancelled", "timeout", "deleted"])("stops on remote %s without claiming success", async status => {
    const h = harness({
      states: [state(status, [], {
        code: 1402,
        error: "secret provider text"
      })]
    });
    await expect(h.build().generate(h.request, h.controller.signal)).rejects.toMatchObject({
      failure: {
        code: status === "cancelled" ? "CANCELLED" : "UPSTREAM_REJECTED"
      }
    });
    expect(h.materializations).toHaveLength(0);
  });
  it.each([[], [{}], ["plain text"], ["https://static.wavespeed.ai/a.mp4", "https://static.wavespeed.ai/b.mp4"], ["https://unverified.example/video.mp4"]].map(outputs => ({
    outputs
  })))("retains original task when completed output is unusable $outputs", async ({
    outputs
  }) => {
    const h = harness({
      states: [state("completed", outputs)]
    });
    await expect(h.build().generate(h.request, h.controller.signal)).rejects.toMatchObject({
      failure: {
        code: "DOWNLOAD_FAILED"
      }
    });
    expect(h.document().bindings[0].state).toBe("polling");
    expect(h.materializations).toHaveLength(0);
  });
  it("retains UNKNOWN reservation after lost submission response and never retries generate", async () => {
    const h = harness({
      submit: new Error("network lost")
    });
    await expect(h.build().generate(h.request, h.controller.signal)).rejects.toMatchObject({
      failure: {
        code: "SUBMISSION_UNKNOWN"
      }
    });
    expect(h.mediaRequests.filter(x => x.path === `/api/v3/${modelId}`)).toHaveLength(1);
    expect(h.document().bindings).toHaveLength(0);
    expect(h.document().reservations).toHaveLength(1);
  });
  it("locally stops accepted job without DELETE and resumes original ID without new upload/generate", async () => {
    const h = harness({
      cancelPoll: true
    });
    await expect(h.build().generate(h.request, h.controller.signal)).rejects.toMatchObject({
      failure: {
        code: "CANCELLED"
      }
    });
    expect(h.mediaRequests.some(x => x.method === "DELETE")).toBe(false);
    const recovery = h.document().bindings[0];
    expect(recovery.state).toBe("polling");
    const count = h.mediaRequests.length;
    await h.build(recovery).generate(h.request, new AbortController().signal);
    expect(h.mediaRequests.slice(count).every(x => x.method === "GET")).toBe(true);
  });
  it("constructs disabled registration with no credential/network and probes enabled connection only by balance", async () => {
    const h = harness();
    expect(typeof a.createWaveSpeedRegistration).toBe("function");
    const disabled = {
      ...h.profile,
      enabled: false,
      credential_ref: undefined
    };
    const reg = a.createWaveSpeedRegistration(disabled, a.createWaveSpeedBindings(disabled), h.dependencies);
    expect(reg.connection.mode).toBe("local-validation");
    expect(h.mediaRequests).toHaveLength(0);
    const enabled = a.createWaveSpeedRegistration(h.profile, a.createWaveSpeedBindings(h.profile), h.dependencies);
    await enabled.connection.probe(new AbortController().signal);
    expect(h.mediaRequests.map(x => [x.method, x.path])).toEqual([["GET", "/api/v3/balance"]]);
  });
  it("respects Retry-After HTTP dates and keeps unknown intermediate states pending", async () => {
    const h = harness({
      states: [response({}, 503, {
        "retry-after": "Thu, 05 Nov 2026 01:00:05 GMT"
      }), state("new-state"), state("completed")]
    });
    await h.build().generate(h.request, h.controller.signal);
    expect(h.sleeps[0]).toBe(5000);
    expect(h.sleeps[1]).toBeGreaterThanOrEqual(2000);
    expect(h.mediaRequests.filter(x => x.method === "GET")).toHaveLength(3);
  });
  it("releases local reservation for definitive unaccepted submit instead of retrying", async () => {
    const h = harness({
      submit: response({
        code: 403,
        message: "inference not permitted"
      }, 403)
    });
    await expect(h.build().generate(h.request, h.controller.signal)).rejects.toMatchObject({
      failure: {
        code: "PERMISSION_DENIED"
      }
    });
    expect(h.document().bindings).toHaveLength(0);
    expect(h.document().reservations ?? []).toHaveLength(0);
    expect(h.mediaRequests.filter(x => x.path === `/api/v3/${modelId}`)).toHaveLength(1);
  });
  it("stops local preparation even when a resolver ignores cancellation", async () => {
    const h = harness();
    h.dependencies.resources.resolve = async () => new Promise(() => {});
    const pending = h.build().generate(h.request, h.controller.signal).then(() => "success", (error: any) => error.failure?.code);
    h.controller.abort();
    expect(await Promise.race([pending, new Promise(resolve => setTimeout(() => resolve("stalled"), 50))])).toBe("CANCELLED");
    expect(h.mediaRequests).toHaveLength(0);
  });
  it.each([{
    balance: response({
      code: 200,
      data: {
        balance: "50"
      }
    }),
    code: "OUTPUT_INVALID"
  }, {
    balance: response({}, 401),
    code: "AUTHENTICATION_FAILED"
  }, {
    balance: response({}, 403),
    code: "PERMISSION_DENIED"
  }, {
    balance: response({}, 429),
    code: "RATE_LIMITED"
  }])("balance authentication probe rejects $code without creating inference", async ({
    balance,
    code
  }) => {
    const h = harness({
      balance
    });
    const reg = a.createWaveSpeedRegistration(h.profile, a.createWaveSpeedBindings(h.profile), h.dependencies);
    await expect(reg.connection.probe(h.controller.signal)).rejects.toMatchObject({
      failure: {
        code
      }
    });
    expect(h.mediaRequests.map(x => [x.method, x.path])).toEqual([["GET", "/api/v3/balance"]]);
  });
  it("persists a late accepted ID after cancellation before returning local stop", async () => {
    const h = harness();
    const original = h.dependencies.media.request;
    h.dependencies.media.request = async input => {
      const observed = await original(input);
      if (input.path === `/api/v3/${modelId}`) h.controller.abort();
      return observed;
    };
    await expect(h.build().generate(h.request, h.controller.signal)).rejects.toMatchObject({
      failure: {
        code: "CANCELLED"
      }
    });
    expect(h.document().bindings[0]).toMatchObject({
      state: "polling",
      identity: {
        external_task_ref: "pred_multi_01"
      }
    });
    expect(h.mediaRequests.filter(x => x.path === `/api/v3/${modelId}`)).toHaveLength(1);
  });
  it("rejects a changed original request before any recovery network access", async () => {
    const h = harness({
      cancelPoll: true
    });
    await expect(h.build().generate(h.request, h.controller.signal)).rejects.toMatchObject({
      failure: {
        code: "CANCELLED"
      }
    });
    const recovery = h.document().bindings[0],
      before = h.mediaRequests.length;
    await expect(h.build(recovery).generate({
      ...h.request,
      prompt: "changed after submit"
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: {
        code: "CONFIG_INVALID"
      }
    });
    expect(h.mediaRequests).toHaveLength(before);
  });
  it("exposes authentic local-unsent proof only for the full original request", async () => {
    expect(typeof a.readWaveSpeedVideoSubmitRejection).toBe("function");
    const h = harness(),
      request = {
        ...h.request,
        parameters: {
          duration_seconds: 65
        }
      };
    const error = await h.build().generate(request, h.controller.signal).catch((value: unknown) => value);
    if (!(error instanceof ProviderOperationError)) throw new Error("Expected an original provider rejection");
    const proof = a.readWaveSpeedVideoSubmitRejection(error, request);
    expect(proof).toMatchObject({
      schema_version: 1,
      kind: "wavespeed-video-submit-rejection",
      disposition: "local-unsent",
      code: "CONFIG_INVALID",
      phase: "configure",
      task_id
    });
    expect(proof).not.toHaveProperty("http_status");
    expect(proof).not.toHaveProperty("fee");
    expect(a.readWaveSpeedVideoSubmitRejection(error, {
      ...request,
      prompt: "another request"
    })).toBeUndefined();
    expect(a.readWaveSpeedVideoSubmitRejection({
      failure: error.failure
    }, request)).toBeUndefined();
    expect(a.readWaveSpeedVideoSubmitRejection(new ProviderOperationError(error.failure), request)).toBeUndefined();
    expect(h.mediaRequests).toHaveLength(0);
  });
  it("binds authenticated generate refusal to original request without retaining supplier secrets", async () => {
    expect(typeof a.readWaveSpeedVideoSubmitRejection).toBe("function");
    const h = harness({
      submit: response({
        code: 403,
        message: "secret supplier response",
        error_code: "API_KEY_PERMISSION_FORBIDDEN",
        required_scope: "inference",
        key_scope: "billing"
      }, 403)
    });
    const error = await h.build().generate(h.request, h.controller.signal).catch((value: unknown) => value);
    if (!(error instanceof ProviderOperationError)) throw new Error("Expected an original provider rejection");
    const proof = a.readWaveSpeedVideoSubmitRejection(error, h.request);
    expect(proof).toMatchObject({
      disposition: "generate-not-accepted",
      http_status: 403,
      failure_class: "permission",
      phase: "submit",
      code: "PERMISSION_DENIED"
    });
    expect(JSON.stringify(proof)).not.toContain("secret supplier response");
    expect(JSON.stringify(proof)).not.toContain("storage.example");
    expect(a.readWaveSpeedVideoSubmitRejection({
      ...error
    }, h.request)).toBeUndefined();
  });
  it.each([response({}, 403), response({
    code: 200,
    data: {
      status: "processing"
    }
  }), response({
    code: 403,
    message: "ambiguous",
    data: {
      id: "possibly-accepted"
    }
  }, 403), new Error("transport failed after send")])("does not mint refusal proof from ambiguous or transport-only failure", async submit => {
    expect(typeof a.readWaveSpeedVideoSubmitRejection).toBe("function");
    const h = harness({
        submit
      }),
      error = await h.build().generate(h.request, h.controller.signal).catch((value: unknown) => value);
    expect(a.readWaveSpeedVideoSubmitRejection(error, h.request)).toBeUndefined();
    expect(error).toMatchObject({
      failure: {
        code: "SUBMISSION_UNKNOWN"
      }
    });
  });
  it("keeps UNKNOWN reservation for the native post-dispatch UPSTREAM_REJECTED shape", async () => {
    const h = harness({ submit: new ProviderOperationError({ adapter: { id: "provider-core", version: "1.0.0" }, provider_id: "provider-core", correlation_id: "correlation_00000000000000000000000000", code: "UPSTREAM_REJECTED", phase: "connect", retryable: false, detail: "Provider HTTP response was rejected" }) });
    const error = await h.build().generate(h.request, h.controller.signal).catch((value: unknown) => value);
    expect(error).toMatchObject({ failure: { code: "SUBMISSION_UNKNOWN" } });expect(h.document().reservations).toHaveLength(1);expect(a.readWaveSpeedVideoSubmitRejection(error, h.request)).toBeUndefined();
  });
  it("retains an accepted job when local stop interrupts materialization", async () => {
    const h = harness({ states: [state("completed")] });
    h.dependencies.materializer.materialize = async () => { h.controller.abort();throw new ProviderOperationError({ adapter: { id: "provider-core", version: "1.0.0" }, provider_id: "provider-core", correlation_id: "correlation_00000000000000000000000000", code: "CANCELLED", phase: "download", retryable: false, detail: "Stopped" }); };
    await expect(h.build().generate(h.request, h.controller.signal)).rejects.toMatchObject({ failure: { code: "CANCELLED" } });
    expect(h.document().bindings[0]).toMatchObject({ state: "polling", identity: { external_task_ref: "pred_multi_01" } });expect(h.document().reservations).toHaveLength(1);
  });
  it("preserves accepted jobs for explicit recovery after poll authorization fails", async () => {
    const h = harness({ states: [response({}, 401), state("completed")] });
    await expect(h.build().generate(h.request, h.controller.signal)).rejects.toMatchObject({ failure: { code: "AUTHENTICATION_FAILED" } });
    const recovery = h.document().bindings[0];expect(recovery).toMatchObject({ state: "polling" });
    const before = h.mediaRequests.length;await h.build(recovery).generate(h.request, new AbortController().signal);
    expect(h.mediaRequests.slice(before).every(x => x.method === "GET")).toBe(true);
  });
  it("denies refusal proofs fabricated by patched WeakMap methods", () => {
    const h = harness(), error = new ProviderOperationError({ adapter: h.profile.adapter, provider_id: "wavespeed", correlation_id: h.request.correlation_id, code: "CONFIG_INVALID", phase: "configure", retryable: false, detail: "fabricated" }), original = WeakMap.prototype.get;
    let result: unknown;
    try { WeakMap.prototype.get = function() { return { proof: { request_digest: createHash("sha256").update(api.canonicalProviderJson(h.request)).digest("hex"), disposition: "local-unsent" }, failure: api.canonicalProviderJson(error.failure) }; };result = a.readWaveSpeedVideoSubmitRejection(error, h.request); } finally { WeakMap.prototype.get = original; }
    expect(result).toBeUndefined();
  });

  it("retains UNKNOWN when the actual native submit transport rejects an oversized response body", async () => {
    const native = new ProviderHttpTransport(withProviderHttpTransportRequestExecutor({ endpointPolicy: new ProviderEndpointPolicy({ lookup: async () => [{ address: "93.184.216.34", family: 4 as const }] }), credentialResolver: { async resolve() { throw Error("No fixture credential"); } } }, (async () => ({ statusCode: 200, headers: {}, body: (async function*() { yield new Uint8Array(8 * 1024 * 1024 + 1); })() })) as never));
    const error = await native.request({ origin: "https://api.wavespeed.ai", path: `/api/v3/${modelId}`, method: "POST", operation: "non-idempotent-submit", headers: {}, json: { fixture: true }, limits: { connect_timeout_ms: 100, first_byte_timeout_ms: 100, idle_timeout_ms: 100, total_timeout_ms: 1000 }, proxy: null }, new AbortController().signal).catch(value => value);
    expect(error).toMatchObject({ failure: { code: "UPSTREAM_REJECTED" } });
    const h = harness({ submit: error });
    const observed = await h.build().generate(h.request, h.controller.signal).catch((value: unknown) => value);
    expect(observed).toMatchObject({ failure: { code: "SUBMISSION_UNKNOWN" } });expect(h.document().reservations).toHaveLength(1);expect(a.readWaveSpeedVideoSubmitRejection(observed, h.request)).toBeUndefined();
  });

  it.each([{ allow: "GET, HEAD, OPTIONS" }, { Allow: "get,\tHead" }, { aLlOw: "PROPFIND, M-SEARCH" }])("records only the authenticated bounded 405 fallback reason for $allow $Allow $aLlOw", async headers => {
    const h = harness({ submit: response({ code: 405, message: "private supplier detail" }, 405, headers) });
    const error = await h.build().generate(h.request, h.controller.signal).catch((value: unknown) => value);
    if (!(error instanceof ProviderOperationError)) throw new Error("Expected original model POST refusal");
    const proof = api.readWaveSpeedVideoSubmitRejection(error, h.request);
    expect(proof).toMatchObject({ disposition: "generate-not-accepted", http_status: 405, code: "UPSTREAM_REJECTED", phase: "submit", retryable: false, fallback_reason: "model-endpoint-post-not-allowed" });
    expect(JSON.stringify(proof)).not.toContain("private supplier detail");expect(proof).not.toHaveProperty("headers");expect(proof).not.toHaveProperty("allow");
    expect(api.readWaveSpeedVideoSubmitRejection(error, { ...h.request, prompt: "changed original" })).toBeUndefined();
    expect(api.readWaveSpeedVideoSubmitRejection(new ProviderOperationError(error.failure), h.request)).toBeUndefined();
    expect(h.document().reservations ?? []).toHaveLength(0);expect(h.mediaRequests.filter(row => row.path === `/api/v3/${modelId}`)).toHaveLength(1);
  });
  it.each([
    { name: "missing Allow", headers: {} },
    { name: "empty Allow", headers: { allow: "" } },
    { name: "whitespace-only Allow", headers: { allow: " \t " } },
    { name: "POST listed", headers: { allow: "GET, POST" } },
    { name: "POST mixed case", headers: { allow: "GET, pOsT" } },
    { name: "duplicate method", headers: { allow: "GET, GET" } },
    { name: "case duplicate method", headers: { allow: "GET, get" } },
    { name: "ambiguous header names", headers: { allow: "GET", Allow: "HEAD" } },
    { name: "wildcard", headers: { allow: "*" } },
    { name: "embedded wildcard", headers: { allow: "M*SEARCH" } },
    { name: "quoted method", headers: { allow: '\"GET\"' } },
    { name: "internal whitespace", headers: { allow: "G ET" } },
    { name: "method parameter", headers: { allow: "GET;POST" } },
    { name: "newline", headers: { allow: "GET\r\nPOST" } },
    { name: "non-ASCII method", headers: { allow: "GÉT" } },
    { name: "leading empty method", headers: { allow: ",GET" } },
    { name: "trailing empty method", headers: { allow: "GET," } },
    { name: "empty middle method", headers: { allow: "GET,,HEAD" } },
    { name: "too many methods", headers: { allow: Array.from({ length: 17 }, (_, index) => `M${index}`).join(",") } },
    { name: "long method", headers: { allow: "A".repeat(33) } },
    { name: "long header", headers: { allow: " ".repeat(1024) + "GET" } },
  ])("does not infer fallback eligibility from invalid or ambiguous 405 Allow: $name", async ({ headers }) => {
    const h = harness({ submit: response({ code: 405, message: "ordinary refusal" }, 405, headers) });
    const error = await h.build().generate(h.request, h.controller.signal).catch((value: unknown) => value);
    const proof = api.readWaveSpeedVideoSubmitRejection(error, h.request);
    expect(proof).toMatchObject({ disposition: "generate-not-accepted", http_status: 405 });expect(proof).not.toHaveProperty("fallback_reason");
  });
  it.each([
    { name: "HTTP 200 envelope", status: 200, body: { code: 405, message: "refused" } },
    { name: "mismatched code", status: 405, body: { code: 400, message: "refused" } },
    { name: "possible accepted ID", status: 405, body: { code: 405, message: "refused", data: { id: "possible" } } },
    { name: "top-level ID", status: 405, body: { code: 405, message: "refused", id: "possible" } },
    { name: "error code", status: 405, body: { code: 405, message: "refused", error_code: "ANY" } },
    { name: "empty error code", status: 405, body: { code: 405, message: "refused", error_code: "" } },
    { name: "required scope", status: 405, body: { code: 405, message: "refused", required_scope: "inference" } },
    { name: "empty required scope", status: 405, body: { code: 405, message: "refused", required_scope: "" } },
    { name: "empty key scope", status: 405, body: { code: 405, message: "refused", key_scope: "" } },
    { name: "key scope", status: 405, body: { code: 405, message: "refused", key_scope: "billing" } },
    { name: "bare status", status: 405, body: {} },
    { name: "HTML proxy response", status: 405, body: "<html>Method not allowed</html>" },
    ...[400, 401, 402, 403, 422, 429].map(status => ({ name: `non-model-method refusal ${status}`, status, body: { code: status, message: "refused" } })),
  ])("does not issue a fallback reason for $name", async ({ status, body }) => {
    const h = harness({ submit: response(body, status, { allow: "GET, HEAD" }) });
    const error = await h.build().generate(h.request, h.controller.signal).catch((value: unknown) => value);
    expect(api.readWaveSpeedVideoSubmitRejection(error, h.request)?.fallback_reason).toBeUndefined();
  });
  it("does not trust a forged exception's fallback reason", async () => {
    const forged = Object.assign(new ProviderOperationError({ adapter: { id: "wavespeed-avatar", version: "1.0.0" }, provider_id: "wavespeed", correlation_id: "correlation_01j00000000000000000000000", model_id: modelId, code: "UPSTREAM_REJECTED", phase: "submit", retryable: false, detail: "method not allowed" }), { fallback_reason: "model-endpoint-post-not-allowed" });
    const h = harness({ submit: forged });
    const error = await h.build().generate(h.request, h.controller.signal).catch((value: unknown) => value);
    expect(api.readWaveSpeedVideoSubmitRejection(error, h.request)).toBeUndefined();expect(h.document().reservations).toHaveLength(1);
  });
  it.each(["upload", "poll"])("does not label authenticated 405 from %s as a generate refusal", async stage => {
    const denied = response({ code: 405, message: "refused" }, 405, { allow: "GET" });
    const h = harness(stage === "poll" ? { states: [denied] } : {});
    if (stage === "upload") { const original = h.dependencies.media.request;h.dependencies.media.request = async input => { const result = await original(input);return input.path === "/api/v3/media/uploads" ? denied : result; }; }
    const error = await h.build().generate(h.request, h.controller.signal).catch((value: unknown) => value);
    expect(api.readWaveSpeedVideoSubmitRejection(error, h.request)).toBeUndefined();
  });

});
