import { z } from "zod";

import {
  parseSpeechOutputMetadata,
  parseSpeechRequest,
  parseSpeechSynthesisResult,
  publishSpeechArtifact,
  speechDiagnostic,
  SpeechSynthesisError,
  throwIfSpeechAborted,
  type SpeechArtifactWriterPort,
  type SpeechFormat,
  type ResourceRef,
  type SpeechSynthesisPort,
  type SpeechSynthesisRequest,
  type SpeechSynthesisResult,
} from "./contracts.js";

const adapter = Object.freeze({ id: "comfyui", version: "1" });
const outputRefSchema = z.string().regex(/^comfy_output_[a-z0-9]{8,64}$/u).brand<"ComfyUiOutputRef">();
const workflowIdSchema = z.string().regex(/^workflow_[a-z0-9]{8,64}$/u);
const submitResponseSchema = z.object({ workflow_id: workflowIdSchema }).strict();
const completionResponseSchema = z.object({
  output_ref: outputRefSchema,
  workflow_id: workflowIdSchema,
}).strict();
type ComfyUiOutputRef = z.infer<typeof outputRefSchema>;

export interface LocalServiceCapability {
  readonly allows: unknown;
  readonly host: unknown;
  readonly port: unknown;
  readonly protocol: unknown;
}

export interface ExactLocalServiceCapabilityPort {
  isExact(value: unknown): value is LocalServiceCapability;
}

export interface ComfyUiSpeechTransportPort {
  synthesize(
    request: {
      readonly format: SpeechFormat;
      readonly local_service: LocalServiceCapability;
      readonly reference_audio?: ResourceRef;
      readonly speed: number;
      readonly text: string;
      readonly voice: string;
    },
    signal: AbortSignal,
  ): Promise<{ readonly output_ref: string; readonly workflow_id: string }>;
}

export interface ComfyUiHttpPort {
  postJson(url: string, body: unknown, signal: AbortSignal): Promise<unknown>;
}

export interface ComfyUiWebSocketPort {
  waitForCompletion(url: string, workflowId: string, signal: AbortSignal): Promise<unknown>;
}

export class ComfyUiExactOriginTransport implements ComfyUiSpeechTransportPort {
  readonly #http: ComfyUiHttpPort;
  readonly #localServiceCapability: ExactLocalServiceCapabilityPort;
  readonly #webSocket: ComfyUiWebSocketPort;

  constructor(options: {
    readonly http: ComfyUiHttpPort;
    readonly localServiceCapability: ExactLocalServiceCapabilityPort;
    readonly webSocket: ComfyUiWebSocketPort;
  }) {
    this.#http = options.http;
    this.#localServiceCapability = options.localServiceCapability;
    this.#webSocket = options.webSocket;
  }

  async synthesize(
    request: Parameters<ComfyUiSpeechTransportPort["synthesize"]>[0],
    signal: AbortSignal,
  ): Promise<Awaited<ReturnType<ComfyUiSpeechTransportPort["synthesize"]>>> {
    if (!this.#localServiceCapability.isExact(request.local_service)) {
      throw new TypeError("ComfyUI local service capability is invalid");
    }
    const endpoints = exactOriginEndpoints(request.local_service);
    throwIfTransportAborted(signal);
    const submit = submitResponseSchema.parse(await this.#http.postJson(
      endpoints.prompt,
      Object.freeze({
        format: request.format,
        ...(request.reference_audio === undefined
          ? {}
          : { reference_audio: request.reference_audio }),
        speed: request.speed,
        text: request.text,
        voice: request.voice,
      }),
      signal,
    ));
    throwIfTransportAborted(signal);
    const completion = completionResponseSchema.parse(
      await this.#webSocket.waitForCompletion(endpoints.webSocket, submit.workflow_id, signal),
    );
    throwIfTransportAborted(signal);
    if (completion.workflow_id !== submit.workflow_id) {
      throw new TypeError("ComfyUI workflow correlation is invalid");
    }
    return Object.freeze(completion);
  }
}

export function isComfyUiSpeechLiveEnabled(
  environment: Readonly<Record<string, string | undefined>>,
): boolean {
  return environment.ONEPIX_LIVE_COMFYUI_SPEECH === "1";
}

export interface VerifiedSpeechDownloadPort {
  (output: ComfyUiOutputRef, signal: AbortSignal): Promise<Uint8Array>;
}

export interface VerifiedSpeechProbePort {
  (
    bytes: Uint8Array,
    expectedFormat: SpeechFormat,
    signal: AbortSignal,
  ): Promise<{ readonly channels: number; readonly duration_seconds: number; readonly sample_rate: number }>;
}

export class ComfyUiSpeechAdapter implements SpeechSynthesisPort {
  readonly #artifactWriter: SpeechArtifactWriterPort;
  readonly #download: VerifiedSpeechDownloadPort | undefined;
  readonly #localServiceCapability: ExactLocalServiceCapabilityPort;
  readonly #localService: unknown;
  readonly #probe: VerifiedSpeechProbePort | undefined;
  readonly #transport: ComfyUiSpeechTransportPort;

  constructor(options: {
    readonly artifactWriter: SpeechArtifactWriterPort;
    readonly download?: VerifiedSpeechDownloadPort;
    readonly localServiceCapability: ExactLocalServiceCapabilityPort;
    readonly localService: unknown;
    readonly probe?: VerifiedSpeechProbePort;
    readonly transport: ComfyUiSpeechTransportPort;
  }) {
    this.#artifactWriter = options.artifactWriter;
    this.#download = options.download;
    this.#localServiceCapability = options.localServiceCapability;
    this.#localService = options.localService;
    this.#probe = options.probe;
    this.#transport = options.transport;
  }

  async synthesize(
    untrustedRequest: SpeechSynthesisRequest,
    signal: AbortSignal,
  ): Promise<SpeechSynthesisResult> {
    const request = parseSpeechRequest(untrustedRequest);
    throwIfSpeechAborted(request, adapter, signal);
    let localService: LocalServiceCapability | undefined;
    try {
      if (this.#localServiceCapability.isExact(this.#localService)) {
        localService = this.#localService;
      }
    } catch {
      localService = undefined;
    }
    if (localService === undefined || this.#download === undefined || this.#probe === undefined) {
      throw new SpeechSynthesisError(
        speechDiagnostic(request, adapter, "SPEECH_UNAVAILABLE", "ComfyUI local service capability is unavailable"),
      );
    }
    let response: Awaited<ReturnType<ComfyUiSpeechTransportPort["synthesize"]>>;
    try {
      response = await this.#transport.synthesize({
        format: request.format,
        local_service: localService,
        ...(request.reference_audio === undefined
          ? {}
          : { reference_audio: request.reference_audio }),
        speed: request.speed,
        text: request.text,
        voice: request.voice,
      }, signal);
    } catch {
      throwIfSpeechAborted(request, adapter, signal);
      throw new SpeechSynthesisError(
        speechDiagnostic(request, adapter, "SPEECH_UNAVAILABLE", "ComfyUI speech transport failed"),
      );
    }
    throwIfSpeechAborted(request, adapter, signal);
    const output = outputRefSchema.safeParse(response.output_ref);
    if (!output.success || !workflowIdSchema.safeParse(response.workflow_id).success) {
      throw new SpeechSynthesisError(
        speechDiagnostic(request, adapter, "MEDIA_OUTPUT_INVALID", "ComfyUI speech output is invalid"),
      );
    }
    let bytes: Uint8Array;
    try {
      bytes = await this.#download(output.data, signal);
    } catch {
      throwIfSpeechAborted(request, adapter, signal);
      throw new SpeechSynthesisError(
        speechDiagnostic(request, adapter, "SPEECH_UNAVAILABLE", "ComfyUI speech download failed"),
      );
    }
    throwIfSpeechAborted(request, adapter, signal);
    let probe: Awaited<ReturnType<VerifiedSpeechProbePort>>;
    try {
      probe = await this.#probe(bytes, request.format, signal);
    } catch {
      throwIfSpeechAborted(request, adapter, signal);
      throw new SpeechSynthesisError(
        speechDiagnostic(request, adapter, "MEDIA_OUTPUT_INVALID", "ComfyUI speech media probe failed"),
      );
    }
    throwIfSpeechAborted(request, adapter, signal);
    const metadata = parseSpeechOutputMetadata(request, adapter, probe);
    const artifact = await publishSpeechArtifact(
      request,
      adapter,
      this.#artifactWriter,
      {
        bytes,
        format: request.format,
        kind: "audio",
        task_id: request.task_id,
      },
      signal,
    );
    return parseSpeechSynthesisResult(request, adapter, {
      adapter,
      artifact,
      channels: metadata.channels,
      diagnostics: [],
      duration_seconds: metadata.duration_seconds,
      format: request.format,
      sample_rate: metadata.sample_rate,
    });
  }
}

function exactOriginEndpoints(capability: LocalServiceCapability): {
  readonly prompt: string;
  readonly webSocket: string;
} {
  if (
    typeof capability.allows !== "function" ||
    typeof capability.host !== "string" ||
    !Number.isInteger(capability.port) ||
    (capability.protocol !== "http:" && capability.protocol !== "https:")
  ) {
    throw new TypeError("ComfyUI local service capability is invalid");
  }
  const host = capability.host.includes(":") ? `[${capability.host}]` : capability.host;
  const origin = `${capability.protocol}//${host}:${String(capability.port)}`;
  const webSocketCapabilityUrl = `${origin}/ws`;
  const endpoints = Object.freeze({
    prompt: `${origin}/api/prompt`,
    webSocket: `${capability.protocol === "https:" ? "wss:" : "ws:"}//${host}:${String(capability.port)}/ws`,
  });
  if (!capability.allows(endpoints.prompt) || !capability.allows(webSocketCapabilityUrl)) {
    throw new TypeError("ComfyUI endpoint is not allowed");
  }
  return endpoints;
}

function throwIfTransportAborted(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason ?? new DOMException("Cancelled", "AbortError");
}
