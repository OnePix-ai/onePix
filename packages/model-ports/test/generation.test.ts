import { isValidVideoSourceCombination } from "@onepix/domain";
import type { ArtifactRef, ResourceRef, TaskId } from "@onepix/domain";
import { describe, expect, expectTypeOf, it } from "vitest";

import {
  adapterIdentitySchema,
  generationDiagnosticSchema,
  imageGenerationRequestSchema,
  imageGenerationResultSchema,
  managedTextGenerationRequestSchema,
  managedTextGenerationResultSchema,
  managedToolBudgetSchema,
  managedToolNameSchema,
  managedToolTraceEntrySchema,
  redactGenerationDetail,
  textGenerationImageRequestSchema,
  textGenerationRequestSchema,
  textGenerationResultSchema,
  textGenerationStreamEventSchema,
  textTokenUsageSchema,
  videoGenerationRequestSchema,
  videoGenerationResultSchema,
  visionAnalysisRequestSchema,
  visionAnalysisResultSchema,
  workflowCancelRequestSchema,
  workflowCollectRequestSchema,
  workflowExecutionResultSchema,
  workflowSubmissionSchema,
  workflowSubmitRequestSchema,
} from "@onepix/model-ports";

const taskId = "20260724_000000_task3" as TaskId;
const otherTaskId = "20260724_000000_other" as TaskId;
const correlationId = "correlation_0123456789abcdefghijklmnop";

function artifact(kind: ArtifactRef["kind"] = "image", owner = taskId): ArtifactRef {
  return {
    digest: "a".repeat(64),
    id: "art_01k00000000000000000000003",
    kind,
    schema_version: 1,
    task_id: owner,
  } as ArtifactRef;
}

function resource(owner = taskId): ResourceRef {
  return {
    digest: "b".repeat(64),
    id: "res_01k00000000000000000000003",
    schema_version: 1,
    task_id: owner,
  } as ResourceRef;
}

const selection = {
  model_id: "flux-1-dev",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "runninghub",
  workflow_id: "image-to-video/v1",
};

const validTextRequest = {
  correlation_id: correlationId,
  max_output_tokens: 512,
  prompt: "A precise provider-neutral prompt",
  response_format: "text" as const,
  selection,
  task_id: taskId,
  temperature: 0.7,
};

describe("inline text generation images", () => {
  it("accepts current-task image references", () => {
    expect(textGenerationImageRequestSchema.parse({
      ...validTextRequest,
      images: [resource(), artifact()],
    }).images).toEqual([resource(), artifact()]);
  });

  it("rejects cross-task images, non-image artifacts, raw URLs, and overlong lists", () => {
    for (const images of [
      [resource(otherTaskId)],
      [artifact("video")],
      ["https://fixture.invalid/image.png"],
      Array.from({ length: 9 }, () => resource()),
    ]) {
      expect(textGenerationImageRequestSchema.safeParse({ ...validTextRequest, images }).success).toBe(false);
    }
  });
});

const validImageRequest = {
  correlation_id: correlationId,
  height: 1_024,
  inputs: [],
  parameters: { guidance_scale: 7 },
  prompt: "A bounded image prompt",
  selection,
  task_id: taskId,
  width: 1_024,
};

const validVideoRequest = {
  correlation_id: correlationId,
  height: 576,
  inputs: [],
  parameters: { enabled: true, nested: { seed: 7 } },
  prompt: "A bounded video prompt",
  selection,
  task_id: taskId,
  width: 1_024,
};

describe("bounded multimodal video references", () => {
  const references = (count: number) => Array.from({ length: count }, (_, i) => ({
    kind: "reference_image" as const,
    resource: { ...resource(), id: `res_${String(i).padStart(26, "0")}` },
  }));
  it("accepts the 50-reference shared container while rejecting 51", () => {
    expect(videoGenerationRequestSchema.safeParse({ ...validVideoRequest, inputs: references(50) }).success).toBe(true);
    expect(videoGenerationRequestSchema.safeParse({ ...validVideoRequest, inputs: references(51) }).success).toBe(false);
  });
});

describe("explicit two-speaker driving inputs", () => {
  const audio = (kind: string, digit: string, owner = taskId) => ({
    kind,
    resource: { ...resource(owner), id: `res_${digit.repeat(26)}` },
  });

  it("retains left/right identity independently of array order", () => {
    const inputs = [audio("driving_audio_right", "2"), audio("driving_audio_left", "1")];
    expect(videoGenerationRequestSchema.parse({ ...validVideoRequest, inputs }).inputs).toEqual(inputs);
  });

  it.each(["driving_audio_left", "driving_audio_right"])("rejects two distinct resources in singular %s", kind => {
    expect(videoGenerationRequestSchema.safeParse({
      ...validVideoRequest, inputs: [audio(kind, "1"), audio(kind, "2")],
    }).success).toBe(false);
  });

  it("rejects single-track authority mixed with explicit speaker tracks", () => {
    for (const kind of ["driving_audio_left", "driving_audio_right"]) {
      expect(videoGenerationRequestSchema.safeParse({
        ...validVideoRequest, inputs: [audio("driving_audio", "1"), audio(kind, "2")],
      }).success).toBe(false);
    }
    expect(videoGenerationRequestSchema.safeParse({
      ...validVideoRequest, inputs: [audio("driving_audio", "1")],
    }).success).toBe(true);
  });

  it("keeps both named tracks inside the generation task", () => {
    expect(videoGenerationRequestSchema.safeParse({
      ...validVideoRequest,
      inputs: [audio("driving_audio_left", "1"), audio("driving_audio_right", "2", otherTaskId)],
    }).success).toBe(false);
  });
});

const validImageResult = {
  adapter: { id: "runninghub", version: "1.0.0" },
  artifact: artifact("image"),
  diagnostics: [],
  height: 1_024,
  mime_type: "image/png",
  task_id: taskId,
  width: 1_024,
};

const validVideoResult = {
  adapter: { id: "runninghub", version: "1.0.0" },
  artifact: artifact("video"),
  diagnostics: [],
  duration_seconds: 4,
  height: 576,
  mime_type: "video/mp4",
  task_id: taskId,
  width: 1_024,
};

const validTextResult = {
  adapter: { id: "runninghub", version: "1.0.0" },
  diagnostics: [],
  response: "Generation complete",
  response_format: "text" as const,
};

const validJsonResult = {
  adapter: { id: "runninghub", version: "1.0.0" },
  diagnostics: [],
  response: { frames: 12, ready: true },
  response_format: "json" as const,
};

const validDiagnostic = {
  code: "UNAVAILABLE" as const,
  detail: "Provider temporarily unavailable",
  retryable: true,
};

const validWorkflowSubmission = {
  adapter: { id: "runninghub", version: "1.0.0" },
  external_task_ref: "job_fixture_01",
  schema_version: 1 as const,
  submitted_at: "2026-07-24T00:00:00.000Z",
};

const validWorkflowCollectRequest = {
  correlation_id: correlationId,
  external_task_ref: "job_fixture_01",
  profile_id: selection.profile_id,
  task_id: taskId,
};

const validWorkflowCancelRequest = {
  correlation_id: correlationId,
  external_task_ref: "job_fixture_01",
  profile_id: selection.profile_id,
  task_id: taskId,
};

const validWorkflowResult = {
  adapter: { id: "runninghub", version: "1.0.0" },
  artifacts: [artifact("video")],
  diagnostics: [],
  external_task_ref: "job_fixture_01",
  task_id: taskId,
};

const validWorkflowSubmitRequest = {
  artifacts: [artifact("image")],
  correlation_id: correlationId,
  parameters: { seed: 7 },
  resources: [resource()],
  selection,
  task_id: taskId,
};

describe("provider-neutral generation contracts", () => {
  it("bounds provider-managed text tools and persists only sanitized trace fields", () => {
    for (const name of [
      "web_search",
      "web_extractor",
      "code_interpreter",
      "web_search_image",
      "image_search",
    ]) expect(managedToolNameSchema.parse(name)).toBe(name);
    expect(() => managedToolNameSchema.parse("shell")).toThrow();
    expect(() => managedToolBudgetSchema.parse({ max_calls: 0 })).toThrow();
    expect(() => managedToolBudgetSchema.parse({ max_calls: 9 })).toThrow();

    const request = managedTextGenerationRequestSchema.parse({
      ...validTextRequest,
      managed_tool_budget: { max_calls: 2 },
      managed_tools: ["web_search", "web_extractor"],
    });
    expect(request.managed_tools).toEqual(["web_search", "web_extractor"]);
    expect(() => managedTextGenerationRequestSchema.parse({
      ...request,
      managed_tools: ["web_search", "web_search"],
    })).toThrow();

    const trace = managedToolTraceEntrySchema.parse({
      citations: [{ title: "Alibaba Model Studio", url: "https://help.aliyun.com/model-studio" }],
      elapsed_ms: 12,
      result_count: 1,
      status: "completed",
      tool: "web_search",
    });
    expect(Object.keys(trace).sort()).toEqual([
      "citations",
      "elapsed_ms",
      "result_count",
      "status",
      "tool",
    ]);
    expect(() => managedToolTraceEntrySchema.parse({
      ...trace,
      citations: [{ title: "unsafe\ntitle", url: "http://example.com" }],
    })).toThrow();
    expect(() => managedToolTraceEntrySchema.parse({
      ...trace,
      raw_output: "secret provider payload",
    })).toThrow();

    expect(managedTextGenerationResultSchema.parse({
      ...validTextResult,
      managed_tool_trace: [trace],
    })).toMatchObject({ response: "Generation complete" });
  });

  it("keeps the reported model as optional metadata for model responses", () => {
    const reported = { ...validTextResult, reported_model_id: "studio/revision-2" };
    expect(textGenerationResultSchema.parse(reported)).toEqual(reported);
    expect(visionAnalysisResultSchema.parse(reported)).toEqual(reported);
    expect(managedTextGenerationResultSchema.parse({ ...reported, managed_tool_trace: [] }).reported_model_id)
      .toBe(reported.reported_model_id);
  });

  it("requires strictly-shaped ordered task-owned image inputs with distinct resources", () => {
    const firstReference = {
      kind: "reference_image" as const,
      resource: resource(),
    };
    const secondReference = {
      kind: "reference_image" as const,
      resource: {
        ...resource(),
        id: "res_01k00000000000000000000004",
      },
    };

    expect(imageGenerationRequestSchema.parse({
      ...validImageRequest,
      inputs: [firstReference, secondReference],
    }).inputs).toEqual([firstReference, secondReference]);
    expect(() => imageGenerationRequestSchema.parse({
      ...validImageRequest,
      inputs: [firstReference, firstReference],
    })).toThrow();
    expect(() => imageGenerationRequestSchema.parse({
      ...validImageRequest,
      inputs: [{
        kind: "reference_image",
        resource: { ...resource(), task_id: otherTaskId },
      }],
    })).toThrow();
    expect(() => imageGenerationRequestSchema.parse({
      ...validImageRequest,
      inputs: Array.from({ length: 17 }, (_, index) => ({
        kind: "reference_image",
        resource: {
          ...resource(),
          id: `res_01k000000000000000000000${String(index).padStart(2, "0")}`,
        },
      })),
    })).toThrow();
    expect(() => imageGenerationRequestSchema.parse({
      ...validImageRequest,
      inputs: [{ ...firstReference, unexpected: true }],
    })).toThrow();
    const { inputs: _inputs, ...requestWithoutInputs } = validImageRequest;
    expect(() => imageGenerationRequestSchema.parse(requestWithoutInputs)).toThrow();
  });

  it("rejects duplicate video input identities and singular roles", () => {
    const firstFrame = {
      kind: "first_frame" as const,
      resource: resource(),
    };

    expect(videoGenerationRequestSchema.parse({
      ...validVideoRequest,
      inputs: [firstFrame],
    }).inputs).toEqual([firstFrame]);
    expect(() => videoGenerationRequestSchema.parse({
      ...validVideoRequest,
      inputs: [firstFrame, firstFrame],
    })).toThrow();
    expect(() => videoGenerationRequestSchema.parse({
      ...validVideoRequest,
      inputs: [
        firstFrame,
        {
          kind: "first_frame",
          resource: {
            ...resource(),
            id: "res_01k00000000000000000000004",
          },
        },
      ],
    })).toThrow();
  });

  it("accepts a task-owned image artifact as a generated-video input", () => {
    const firstFrame = {
      kind: "first_frame" as const,
      resource: artifact("image"),
    };

    expect(videoGenerationRequestSchema.parse({
      ...validVideoRequest,
      inputs: [firstFrame],
    }).inputs).toEqual([firstFrame]);
    expect(() => videoGenerationRequestSchema.parse({
      ...validVideoRequest,
      inputs: [{
        ...firstFrame,
        resource: artifact("image", otherTaskId),
      }],
    })).toThrow();
  });

  it("defines bounded Vision requests and strict shared token usage", () => {
    expect(visionAnalysisRequestSchema.parse({
      correlation_id: "correlation_01j00000000000000000000000",
      inputs: [{ kind: "image", resource: resource() }],
      max_output_tokens: 1_024,
      prompt: "Describe the subject.",
      response_format: "json",
      selection: {
        model_id: "qwen-vl",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "dashscope",
      },
      task_id: taskId,
      temperature: 0,
    }).inputs).toHaveLength(1);
    expect(() => textTokenUsageSchema.parse({
      input_tokens: 4,
      output_tokens: 3,
      total_tokens: 8,
    })).toThrow();
    expect(visionAnalysisResultSchema.parse({
      adapter: { id: "dashscope", version: "1.0.0" },
      diagnostics: [],
      response: { subject: "tree" },
      response_format: "json",
      usage: { input_tokens: 4, output_tokens: 3, total_tokens: 7 },
    }).usage).toEqual({ input_tokens: 4, output_tokens: 3, total_tokens: 7 });
  });

  it("accepts one explicit data-only function proposal on plain text generation", () => {
    const proposal={name:"decide",parameters:{type:"object",properties:{answer:{type:"string"}}}};
    const request={...validTextRequest,response_format:"json",function_proposal:proposal};
    expect(textGenerationRequestSchema.parse(request)).toEqual(request);
    for (const invalid of [[proposal],{...proposal,name:"run tool"},{...proposal,name:"constructor"},
      {...proposal,parameters:{type:"array"}},{...proposal,parameters:{type:"object",$ref:"https://example.test/schema"}},
      {...proposal,execute:true},{...proposal,description:"x".repeat(1025)}]) {
      expect(textGenerationRequestSchema.safeParse({...request,function_proposal:invalid}).success).toBe(false);
    }
    expect(managedTextGenerationRequestSchema.safeParse({...request,managed_tools:["web_search"],managed_tool_budget:{max_calls:1}}).success).toBe(false);
    expect(textGenerationImageRequestSchema.safeParse({...request,images:[resource()]}).success).toBe(false);
  });

  it("bounds proposal schemas and admits local definitions without resolving remote references", () => {
    const accepts = (parameters: unknown) => textGenerationRequestSchema.safeParse({
      ...validTextRequest, response_format: "json", function_proposal: { name: "onepix_propose", parameters },
    }).success;
    expect(accepts({ type: "object", properties: { proposal: { $ref: "#/$defs/decision" } },
      $defs: { decision: { type: "object" } } })).toBe(true);
    expect(accepts({ type: "object", properties: { proposal: { $dynamicRef: "file://nested" } } })).toBe(false);
    expect(accepts({ type: "object", description: "界".repeat(100_000) })).toBe(false);
    let nested: object = {};
    for (let i = 0; i < 65; i++) nested = { item: nested };
    expect(accepts({ type: "object", properties: nested })).toBe(false);
    const cyclic: Record<string, unknown> = { type: "object" };
    cyclic.properties = cyclic;
    expect(accepts(cyclic)).toBe(false);
    expect(accepts({ type: "object", get properties() { throw Error("Accessors are unsafe"); } })).toBe(false);
  });

  it("rejects provider SDK fields from strict generation requests", () => {
    expect(textGenerationRequestSchema.parse(validTextRequest)).toEqual(validTextRequest);
    expect(() => textGenerationRequestSchema.parse({
      ...validTextRequest,
      apiKey: "must-not-cross",
    })).toThrow();
    expect(() => imageGenerationRequestSchema.parse({
      correlation_id: correlationId,
      height: Number.POSITIVE_INFINITY,
      inputs: [],
      parameters: { guidance: 7 },
      prompt: "A bounded image prompt",
      selection,
      task_id: taskId,
      width: 1_024,
    })).toThrow();
    expect(() => videoGenerationRequestSchema.parse({
      ...validVideoRequest,
    })).not.toThrow();
    expect(() => videoGenerationRequestSchema.parse({
      correlation_id: correlationId,
      height: 576,
      inputs: [],
      parameters: { started_at: new Date() },
      prompt: "A bounded video prompt",
      selection,
      task_id: taskId,
      width: 1_024,
    })).toThrow();
    expect(() => videoGenerationRequestSchema.parse({
      correlation_id: correlationId,
      height: 576,
      inputs: [],
      parameters: { output: "C:\\private\\render.mp4" },
      prompt: "A bounded video prompt",
      selection,
      task_id: taskId,
      width: 1_024,
    })).toThrow();
    expect(() => videoGenerationRequestSchema.parse({
      correlation_id: correlationId,
      height: 576,
      inputs: [],
      parameters: { provider: { apiKey: "must-not-cross" } },
      prompt: "A bounded video prompt",
      selection,
      task_id: taskId,
      width: 1_024,
    })).toThrow();
    expect(() => videoGenerationRequestSchema.parse({
      correlation_id: correlationId,
      height: 576,
      inputs: [],
      parameters: { output: "/private/render.mp4" },
      prompt: "A bounded video prompt",
      selection,
      task_id: taskId,
      width: 1_024,
    })).toThrow();
  });

  it("rejects credential-shaped parameter keys in common naming forms", () => {
    const credentialKeys = [
      "token",
      "accessToken",
      "access_token",
      "access-token",
      "key",
      "apiKey",
      "api_key",
      "api-key",
      "secret",
      "clientSecret",
      "client_secret",
      "client-secret",
      "auth",
      "authorization",
      "accessKey",
      "access_key",
      "access-key",
      "password",
      "credential",
      "privateKey",
      "private_key",
      "private-key",
      "signature",
      "xAmzSignature",
      "x_amz_signature",
      "x-amz-signature",
    ] as const;

    for (const key of credentialKeys) {
      expect(() => videoGenerationRequestSchema.parse({
        ...validVideoRequest,
        parameters: { [key]: "must-not-cross" },
      }), key).toThrow();
    }
  });

  it("rejects embedded credentials and absolute paths in parameter strings", () => {
    const unsafeValues = [
      "prefix Bearer embedded-token suffix",
      "prefix token=embedded-token suffix",
      "provider key sk-proj-0123456789abcdef",
      "compact eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJwcml2YXRlIn0.signaturevalue",
      "fetch https://storage.invalid/file?X-Amz-Signature=signed-value",
      "fetch https://user:password@provider.invalid/file",
      "fetch //user:password@provider.invalid/file",
      "write to /private/render.mp4",
      "write to C:\\private\\render.mp4",
      "write to \\\\server\\share\\render.mp4",
      "prefix:/private/render.mp4",
      "prefix:C:/private/render.mp4",
      "prefix:C:\\private\\render.mp4",
      "prefix:\\\\server\\share\\render.mp4",
      "prefix://server/share/render.mp4",
      "file://server/share/render.mp4",
    ] as const;

    for (const value of unsafeValues) {
      expect(() => videoGenerationRequestSchema.parse({
        ...validVideoRequest,
        parameters: { note: value },
      }), value).toThrow();
    }
  });

  it("rejects media and routing data hidden in direct-generation parameters", () => {
    const unsafeParameters = [
      { source: "http://provider.invalid/media.png" },
      { source: "https://provider.invalid/media.png" },
      { nested: { endpoint: "ws://provider.invalid/jobs/fixture" } },
      { nested: { endpoint: "wss://provider.invalid/jobs/fixture" } },
      { payload: ["data:image/png;base64,AAAA"] },
      { source: "file:///private/render.mp4" },
      { source: "/private/render.mp4" },
      { source: "C:\\private\\render.mp4" },
      { source: "./frames/input.png" },
      { source: "../frames/input.png" },
      { source: "frames\\input.png" },
      { source: "frames/input.png" },
      { source: taskId },
      { settings: [{ value: "task_fixture" }, { value: "task-fixture" }] },
      { task_id: taskId },
      { model_id: selection.model_id },
      { provider_ref: "provider:jobs/fixture" },
      { output_route: "direct" },
      { nested: resource() },
    ] as const;

    for (const parameters of unsafeParameters) {
      expect(() => imageGenerationRequestSchema.parse({
        ...validImageRequest,
        parameters,
      }), JSON.stringify(parameters)).toThrow();
      expect(() => videoGenerationRequestSchema.parse({
        ...validVideoRequest,
        parameters,
      }), JSON.stringify(parameters)).toThrow();
    }
  });

  it("keeps scalar direct-media parameters provider-neutral", () => {
    expect(videoGenerationRequestSchema.parse({
      ...validVideoRequest,
      parameters: {
        duration: 4,
        negative_prompt: "watermark, text",
        output_format: "mp4",
        quality: "high",
        ratio: "16:9",
        seed: 7,
      },
    }).parameters).toEqual({
      duration: 4,
      negative_prompt: "watermark, text",
      output_format: "mp4",
      quality: "high",
      ratio: "16:9",
      seed: 7,
    });
  });

  it("keeps workflow parameter pass-through separate from direct media", () => {
    expect(workflowSubmitRequestSchema.parse({
      ...validWorkflowSubmitRequest,
      parameters: {
        callback: "https://provider.invalid/jobs/fixture",
        output_path: "relative/render.mp4",
        provider_ref: "provider:jobs/fixture",
      },
    }).parameters).toEqual({
      callback: "https://provider.invalid/jobs/fixture",
      output_path: "relative/render.mp4",
      provider_ref: "provider:jobs/fixture",
    });
  });

  it("accepts only task-owned media artifacts with normalized finite metadata", () => {
    expect(imageGenerationResultSchema.parse({
      adapter: { id: "runninghub", version: "1.0.0" },
      artifact: artifact("image"),
      diagnostics: [],
      height: 1_024,
      mime_type: "image/png",
      task_id: taskId,
      width: 1_024,
    })).toMatchObject({ artifact: { task_id: taskId } });
    expect(() => imageGenerationResultSchema.parse({
      adapter: { id: "runninghub", version: "1.0.0" },
      artifact: artifact("image", otherTaskId),
      diagnostics: [],
      height: 1_024,
      mime_type: "image/png",
      task_id: taskId,
      width: 1_024,
    })).toThrow();
    expect(() => videoGenerationResultSchema.parse({
      ...validVideoResult,
      duration_seconds: Number.NaN,
    })).toThrow();
  });

  it("enforces prompt and capability-selection boundaries one field at a time", () => {
    expect(textGenerationRequestSchema.parse({
      ...validTextRequest,
      prompt: "p",
    }).prompt).toBe("p");
    expect(textGenerationRequestSchema.parse({
      ...validTextRequest,
      prompt: "p".repeat(2 * 1_024 * 1_024),
    }).prompt).toHaveLength(2 * 1_024 * 1_024);
    expect(() => textGenerationRequestSchema.parse({
      ...validTextRequest,
      prompt: "",
    })).toThrow();
    expect(() => textGenerationRequestSchema.parse({
      ...validTextRequest,
      prompt: "p".repeat(2 * 1_024 * 1_024 + 1),
    })).toThrow();

    expect(textGenerationRequestSchema.parse({
      ...validTextRequest,
      selection: { ...selection, model_id: "m".repeat(128) },
    }).selection.model_id).toHaveLength(128);
    expect(() => textGenerationRequestSchema.parse({
      ...validTextRequest,
      selection: { ...selection, model_id: "" },
    })).toThrow();
    expect(() => textGenerationRequestSchema.parse({
      ...validTextRequest,
      selection: { ...selection, model_id: "m".repeat(129) },
    })).toThrow();

    expect(textGenerationRequestSchema.parse({
      ...validTextRequest,
      selection: { ...selection, provider_id: `p${"0".repeat(63)}` },
    }).selection.provider_id).toHaveLength(64);
    expect(() => textGenerationRequestSchema.parse({
      ...validTextRequest,
      selection: { ...selection, provider_id: "" },
    })).toThrow();
    expect(() => textGenerationRequestSchema.parse({
      ...validTextRequest,
      selection: { ...selection, provider_id: `p${"0".repeat(64)}` },
    })).toThrow();
    expect(() => textGenerationRequestSchema.parse({
      ...validTextRequest,
      selection: { ...selection, provider_id: "RunningHub" },
    })).toThrow();

    expect(textGenerationRequestSchema.parse({
      ...validTextRequest,
      selection: { ...selection, workflow_id: "w".repeat(256) },
    }).selection.workflow_id).toHaveLength(256);
    expect(textGenerationRequestSchema.parse({
      ...validTextRequest,
      selection: {
        model_id: selection.model_id,
        profile_id: selection.profile_id,
        provider_id: selection.provider_id,
      },
    }).selection.workflow_id).toBeUndefined();
    expect(() => textGenerationRequestSchema.parse({
      ...validTextRequest,
      selection: { ...selection, workflow_id: "" },
    })).toThrow();
    expect(() => textGenerationRequestSchema.parse({
      ...validTextRequest,
      selection: { ...selection, workflow_id: "w".repeat(257) },
    })).toThrow();
  });

  it("enforces output-token and temperature boundaries one field at a time", () => {
    for (const max_output_tokens of [1, 32_768] as const) {
      expect(textGenerationRequestSchema.parse({
        ...validTextRequest,
        max_output_tokens,
      }).max_output_tokens).toBe(max_output_tokens);
    }
    for (const max_output_tokens of [0, 1.5, 32_769, Number.POSITIVE_INFINITY] as const) {
      expect(() => textGenerationRequestSchema.parse({
        ...validTextRequest,
        max_output_tokens,
      }), String(max_output_tokens)).toThrow();
    }

    for (const temperature of [0, 2] as const) {
      expect(textGenerationRequestSchema.parse({
        ...validTextRequest,
        temperature,
      }).temperature).toBe(temperature);
    }
    for (const temperature of [-0.01, 2.01, Number.NaN, Number.POSITIVE_INFINITY] as const) {
      expect(() => textGenerationRequestSchema.parse({
        ...validTextRequest,
        temperature,
      }), String(temperature)).toThrow();
    }
  });

  it("enforces finite exact-dimension boundaries one field at a time", () => {
    expect(imageGenerationRequestSchema.parse({
      ...validImageRequest,
      width: 1,
    }).width).toBe(1);
    expect(imageGenerationRequestSchema.parse({
      ...validImageRequest,
      height: 16_384,
    }).height).toBe(16_384);

    for (const width of [0, 16_385, Number.NaN, Number.POSITIVE_INFINITY] as const) {
      expect(() => imageGenerationRequestSchema.parse({
        ...validImageRequest,
        width,
      }), String(width)).toThrow();
    }
    for (const height of [0, 16_385, Number.NaN, Number.POSITIVE_INFINITY] as const) {
      expect(() => videoGenerationRequestSchema.parse({
        ...validVideoRequest,
        height,
      }), String(height)).toThrow();
    }
  });

  it("accepts lowercase normalized MIME types from the matching media family", () => {
    expect(imageGenerationResultSchema.parse({
      ...validImageResult,
      mime_type: "image/avif",
    }).mime_type).toBe("image/avif");
    expect(videoGenerationResultSchema.parse({
      ...validVideoResult,
      mime_type: "video/webm",
    }).mime_type).toBe("video/webm");
  });

  it("rejects cross-family, text, uppercase, and parameterized image MIME types", () => {
    const invalidMimeTypes = [
      "video/mp4",
      "text/plain",
      "Image/PNG",
      "image/PNG",
      "image/png;charset=binary",
    ] as const;

    for (const mime_type of invalidMimeTypes) {
      expect(() => imageGenerationResultSchema.parse({
        ...validImageResult,
        mime_type,
      }), mime_type).toThrow();
    }
  });

  it("rejects cross-family, text, uppercase, and parameterized video MIME types", () => {
    const invalidMimeTypes = [
      "image/png",
      "text/plain",
      "Video/MP4",
      "video/MP4",
      "video/mp4;charset=binary",
    ] as const;

    for (const mime_type of invalidMimeTypes) {
      expect(() => videoGenerationResultSchema.parse({
        ...validVideoResult,
        mime_type,
      }), mime_type).toThrow();
    }
  });

  it("redacts bounded diagnostic details with speech-compatible patterns", () => {
    const detail = redactGenerationDetail(
      `Bearer private-token https://private.invalid C:\\private\\token.txt /private/token.txt ${"x".repeat(2_000)}`,
      "private-token",
    );

    expect(detail).not.toContain("private-token");
    expect(detail).not.toContain("https://private.invalid");
    expect(detail).not.toContain("C:\\private\\token.txt");
    expect(detail).not.toContain("/private/token.txt");
    expect(detail).toHaveLength(1_024);
    expect(generationDiagnosticSchema.parse({
      code: "UNAVAILABLE",
      detail,
      retryable: true,
    })).toEqual({ code: "UNAVAILABLE", detail, retryable: true });
  });

  it("deterministically redacts unsafe detail passed directly through the diagnostic schema", () => {
    const unsafeDetails = [
      ["Bearer direct-token", "direct-token"],
      ["provider key sk-proj-0123456789abcdef", "sk-proj-0123456789abcdef"],
      [
        "compact eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJwcml2YXRlIn0.signaturevalue",
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJwcml2YXRlIn0.signaturevalue",
      ],
      ["password=direct-password", "direct-password"],
      ["https://user:direct-password@provider.invalid/file", "direct-password"],
      ["write /private/direct-output.txt", "/private/direct-output.txt"],
      ["write C:/private/direct-output.txt", "C:/private/direct-output.txt"],
      ["write \\\\server\\share\\direct-output.txt", "\\\\server\\share\\direct-output.txt"],
      ["prefix:/private/direct-output.txt", "/private/direct-output.txt"],
      ["prefix:C:/private/direct-output.txt", "C:/private/direct-output.txt"],
      ["prefix:C:\\private\\direct-output.txt", "C:\\private\\direct-output.txt"],
      [
        "prefix:\\\\server\\share\\direct-output.txt",
        "\\\\server\\share\\direct-output.txt",
      ],
      [
        "prefix://server/share/direct-output.txt",
        "prefix://server/share/direct-output.txt",
      ],
      [
        "file://server/share/direct-output.txt",
        "file://server/share/direct-output.txt",
      ],
      [
        "https://provider.invalid/jobs/fixture",
        "https://provider.invalid/jobs/fixture",
      ],
    ] as const;

    for (const [detail, secret] of unsafeDetails) {
      const parsed = generationDiagnosticSchema.parse({
        ...validDiagnostic,
        detail,
      });
      expect(parsed.detail, detail).not.toContain(secret);
      expect(parsed.detail.length, detail).toBeLessThanOrEqual(1_024);
    }
  });

  it("correlates text and JSON response payloads with a strict discriminated union", () => {
    expect(textGenerationResultSchema.parse(validTextResult)).toEqual(validTextResult);
    expect(textGenerationResultSchema.parse(validJsonResult)).toEqual(validJsonResult);

    for (const response of [null, true, 7, [1, 2], { nested: ["value"] }] as const) {
      expect(textGenerationResultSchema.parse({
        ...validJsonResult,
        response,
      }).response).toEqual(response);
    }

    expect(() => textGenerationResultSchema.parse({
      ...validTextResult,
      response: { message: "not text" },
    })).toThrow();
    expect(() => textGenerationResultSchema.parse({
      ...validJsonResult,
      response: "not structured JSON",
    })).toThrow();
  });

  it("accepts the exact public native command in a structured Creator response while rejecting mixed credentials", () => {
    const command = "resources.knowledge.read-section";
    const response = { schema_version: 2, type: "command", tool: { id: command, version: "1.0.0" }, input: { query: command, limit: 8 } };
    expect(textGenerationResultSchema.safeParse({ ...validJsonResult, response }).success).toBe(true);
    for (const query of [
      `${command} eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.dGVzdHNpZ25hdHVyZQ`,
      `Bearer ${command}`, `token=${command}`,
    ]) {
      expect(textGenerationResultSchema.safeParse({ ...validJsonResult, response: { ...response, input: { query, limit: 8 } } }).success, query).toBe(false);
    }
  });

  it.each(["角色 / 场景 / 镜头", "image / video", "卡通 / 现实", "阶段 / 继续"]) ("accepts narrative slash separators in structured generation: %s", assistant_message => {
    const response = { schema_version: 2, type: "reply", assistant_message, rolling_summary: "Brief ready" };
    expect(textGenerationResultSchema.safeParse({ ...validJsonResult, response }).success).toBe(true);
  });
  it.each(["/", " / ", "'/'", "path=/", "root:/ ", "/ private/file", "  / private/file", "path=\"/ private/file\"", "路径 '/'结束", "/private/render.mp4", "write to /Users/example/video.mp4", "C:/private/render.mp4", "Bearer synthetic-test-value", "token=synthetic-test-value"]) ("still rejects actual path or credential data: %s", assistant_message => {
    expect(textGenerationResultSchema.safeParse({ ...validJsonResult, response: { assistant_message } }).success).toBe(false);
  });

  it("narrows text-generation response types by response_format", () => {
    const result = textGenerationResultSchema.parse(
      Math.random() > 0.5 ? validTextResult : validJsonResult,
    );

    if (result.response_format === "text") {
      expectTypeOf(result.response).toEqualTypeOf<string>();
    } else {
      expectTypeOf(result.response).not.toEqualTypeOf<string>();
    }
  });

  it("accepts only strict bounded text-generation stream events", () => {
    expect(textGenerationStreamEventSchema.parse({
      sequence: 0,
      text: "Quiet ",
      type: "text.delta",
    })).toEqual({ sequence: 0, text: "Quiet ", type: "text.delta" });
    expect(textGenerationStreamEventSchema.parse({
      result: validTextResult,
      type: "response.completed",
    })).toEqual({ result: validTextResult, type: "response.completed" });

    for (const value of [
      { sequence: -1, text: "x", type: "text.delta" },
      { sequence: 0, text: "", type: "text.delta" },
      { extra: true, sequence: 0, text: "x", type: "text.delta" },
      { sequence: 0, text: "界".repeat(22_000), type: "text.delta" },
      { result: validTextResult, sequence: 1, type: "response.completed" },
    ]) {
      expect(textGenerationStreamEventSchema.safeParse(value).success).toBe(false);
    }
  });
});

describe("workflow lifecycle contract", () => {
  it("requires exact profile identity for collect and cancel", () => {
    for (const schema of [workflowCollectRequestSchema, workflowCancelRequestSchema]) {
      const { profile_id: _profileId, ...legacy } = validWorkflowCollectRequest;
      expect(schema.safeParse(legacy).success).toBe(false);
      expect(schema.parse(validWorkflowCollectRequest)).toMatchObject({
        profile_id: selection.profile_id,
      });
    }
  });

  it("preserves the submission ref for collect without provider client state", () => {
    const submission = workflowSubmissionSchema.parse(validWorkflowSubmission);
    expect(submission.external_task_ref).toBe("job_fixture_01");
    expect(adapterIdentitySchema.parse(submission.adapter)).toEqual(submission.adapter);
    expect(workflowCollectRequestSchema.parse({
      correlation_id: correlationId,
      external_task_ref: submission.external_task_ref,
      profile_id: selection.profile_id,
      task_id: taskId,
    })).toMatchObject({ external_task_ref: "job_fixture_01" });
    expect(() => workflowCollectRequestSchema.parse({
      correlation_id: correlationId,
      external_task_ref: submission.external_task_ref,
      profile_id: selection.profile_id,
      task_id: taskId,
      client: { apiKey: "must-not-cross" },
    })).toThrow();
  });

  it("keeps external refs compatible with PipelineStepRuntime registration", () => {
    const boundaryRef = "a".repeat(256);

    expect(workflowSubmissionSchema.parse({
      ...validWorkflowSubmission,
      external_task_ref: boundaryRef,
    }).external_task_ref).toBe(boundaryRef);
    expect(workflowCollectRequestSchema.parse({
      ...validWorkflowCollectRequest,
      external_task_ref: "provider/jobs.fixture-01:attempt/2",
    }).external_task_ref).toBe("provider/jobs.fixture-01:attempt/2");
    expect(workflowCancelRequestSchema.parse(validWorkflowCancelRequest)).toEqual(
      validWorkflowCancelRequest,
    );
    expect(workflowExecutionResultSchema.parse(validWorkflowResult)).toEqual(
      validWorkflowResult,
    );
  });

  it("rejects secret, URL, and absolute-path-shaped external refs everywhere", () => {
    const unsafeRefs = [
      "secret-value",
      "client_secret",
      "provider/access-token/job",
      "token:secret-value",
      "signature:signed-value",
      "https://provider.invalid/jobs/fixture",
      "/private/provider-job",
      "C:/private/provider-job",
      "//server/share/provider-job",
    ] as const;

    for (const external_task_ref of unsafeRefs) {
      expect(() => workflowSubmissionSchema.parse({
        ...validWorkflowSubmission,
        external_task_ref,
      }), external_task_ref).toThrow();
      expect(() => workflowCollectRequestSchema.parse({
        ...validWorkflowCollectRequest,
        external_task_ref,
      }), external_task_ref).toThrow();
      expect(() => workflowCancelRequestSchema.parse({
        ...validWorkflowCancelRequest,
        external_task_ref,
      }), external_task_ref).toThrow();
      expect(() => workflowExecutionResultSchema.parse({
        ...validWorkflowResult,
        external_task_ref,
      }), external_task_ref).toThrow();
    }
  });

  it("rejects external refs outside the shared 1 to 256 character boundary", () => {
    expect(() => workflowSubmissionSchema.parse({
      ...validWorkflowSubmission,
      external_task_ref: "",
    })).toThrow();
    expect(() => workflowSubmissionSchema.parse({
      ...validWorkflowSubmission,
      external_task_ref: "a".repeat(257),
    })).toThrow();
    expect(() => workflowSubmissionSchema.parse({
      ...validWorkflowSubmission,
      external_task_ref: "job fixture 01",
    })).toThrow();
  });

  it("rejects workflow media that is not owned by the request task", () => {
    expect(() => workflowExecutionResultSchema.parse({
      adapter: { id: "runninghub", version: "1.0.0" },
      artifacts: [artifact("video", otherTaskId)],
      diagnostics: [],
      external_task_ref: "job_fixture_01",
      task_id: taskId,
    })).toThrow();
  });

  it("rejects workflow submit artifacts and resources owned by another task", () => {
    expect(() => workflowSubmitRequestSchema.parse({
      ...validWorkflowSubmitRequest,
      artifacts: [artifact("image", otherTaskId)],
    })).toThrow();
    expect(() => workflowSubmitRequestSchema.parse({
      ...validWorkflowSubmitRequest,
      resources: [resource(otherTaskId)],
    })).toThrow();
  });

  it("accepts a complete provider-neutral workflow submission request", () => {
    expect(workflowSubmitRequestSchema.parse(validWorkflowSubmitRequest)).toEqual(
      validWorkflowSubmitRequest,
    );
  });
});

describe("HappyWan generation contracts", () => {
  const request = { ...validVideoRequest, selection: {
    model_id: "happywan", provider_id: "dashscope", profile_id: selection.profile_id,
  }, parameters: { reference_task_type: "reference" } };
  const source_media = Array.from({ length: 70 }, (_, index) => ({
    kind: index < 50 ? "reference_image" : index < 60 ? "reference_video" : "reference_audio",
    url: `https://assets.example.com/${index}`,
  }));
  it("accepts ordered local and URL sources, 70 references and media-only requests", () => {
    expect(videoGenerationRequestSchema.safeParse({ ...request, source_media, prompt: "" }).success).toBe(true);
    expect(videoGenerationRequestSchema.safeParse({ ...request, prompt: "图".repeat(25000) }).success).toBe(true);
    for (const invalid of [
      { ...request, source_media: [...source_media, source_media[0]] },
      { ...request, source_media: [{ kind: "reference_image", resource: resource(otherTaskId) }] },
      { ...request, source_media, inputs: [{ kind: "first_frame", resource: resource() }] },
      { ...request, source_media, selection },
      { ...request, prompt: "" },
      { ...request, source_media: [{ kind: "reference_video", url: "file:///tmp/source.mov" }] },
      { ...request, source_media: [{ kind: "reference_video", url: "https:example.com/movie" }] },
      { ...request, source_media: [{ kind: "reference_video", url: "oss://dashscope-instant/session/../movie" }] },
    ]) expect(videoGenerationRequestSchema.safeParse(invalid).success).toBe(false);
  });
  it("retains only a task-owned image as the returned last frame", () => {
    expect(videoGenerationResultSchema.parse({ ...validVideoResult, last_frame: { ...artifact("image"), id: "art_01k00000000000000000000004" } }).last_frame?.kind).toBe("image");
    for (const last_frame of [artifact("video"), artifact("image", otherTaskId)]) {
      expect(videoGenerationResultSchema.safeParse({ ...validVideoResult, last_frame }).success).toBe(false);
    }
  });
});

it("preflights the adaptive frame ratio required by reviewed Seedance 2.5 models", () => {
  const selection = {provider_id:"volcengine-agent-plan",model_id:"doubao-seedance-2.5"};
  expect(isValidVideoSourceCombination(selection,["first_frame"],{ratio:"16:9"})).toBe(false);
  expect(isValidVideoSourceCombination(selection,["first_frame","last_frame"],{})).toBe(true);
  expect(isValidVideoSourceCombination(selection,["reference_video"],{ratio:"16:9"})).toBe(true);
});
