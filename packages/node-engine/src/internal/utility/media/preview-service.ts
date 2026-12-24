import type {
  ArtifactPutRequest,
  RenderUseCaseRequest,
} from "@onepix/application";
import {
  renderBridgeTerminalSchema,
  renderRequestedPayloadSchema,
  utilityCommandSchema,
  utilityEventSchema,
  type RenderRequestedPayload,
  type UtilityCommand,
} from "@onepix/contracts";
import {
  artifactRecordSchema,
  previewRefSchema,
  relativeArtifactPathSchema,
  type ArtifactRecord,
  type PreviewRef,
} from "@onepix/domain";
import { missingGlyphMessage, type RenderRequest, type RenderResult } from "@onepix/media";

import {
  TemplateRenderService,
  preparePreviewRenderOperation,
  type TemplateRenderServiceDependencies,
  type VerifiedTemplateRender,
} from "./template-render-service.js";

type PortListener = (...args: unknown[]) => void;

export interface UtilityBridgeMessagePort {
  close(): void;
  off(event: "close" | "message", listener: PortListener): void;
  on(event: "close" | "message", listener: PortListener): void;
  start(): void;
}

export interface UtilityRenderBridgeClientDependencies {
  readonly clock: { now(): Date };
  readonly publish: (event: unknown) => void;
  readonly timer: {
    clearTimeout(handle: unknown): void;
    setTimeout(callback: () => void, delayMs: number): unknown;
  };
}

interface PendingRender {
  readonly abortListener: () => void;
  readonly reject: (error: unknown) => void;
  readonly request: RenderRequest;
  readonly resolve: (result: RenderResult) => void;
  readonly signal: AbortSignal;
  readonly timeout: unknown;
  closeListener: PortListener | undefined;
  messageListener: PortListener | undefined;
  port: UtilityBridgeMessagePort | undefined;
  settled: boolean;
}

export interface UtilityRenderBridgePort {
  render(
    payload: RenderRequestedPayload,
    signal: AbortSignal,
  ): Promise<RenderResult>;
}

export class UtilityRenderBridgeClient implements UtilityRenderBridgePort {
  readonly #dependencies: UtilityRenderBridgeClientDependencies;
  readonly #pending = new Map<string, PendingRender>();
  #disposed = false;

  constructor(dependencies: UtilityRenderBridgeClientDependencies) {
    this.#dependencies = dependencies;
  }

  render(
    value: RenderRequestedPayload,
    signal: AbortSignal,
  ): Promise<RenderResult> {
    if (this.#disposed) {
      return Promise.reject(new Error("Utility render bridge is disposed"));
    }
    const payload = renderRequestedPayloadSchema.parse(value);
    const { request } = payload;
    if (this.#pending.has(request.request_id)) {
      return Promise.reject(new Error("Duplicate render bridge request"));
    }
    if (signal.aborted) {
      return Promise.reject(abortReason(signal));
    }

    let resolve!: (result: RenderResult) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<RenderResult>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    const abortListener = (): void => {
      this.#settle(
        request.request_id,
        undefined,
        abortReason(signal),
      );
    };
    const timeout = this.#dependencies.timer.setTimeout(() => {
      this.#settle(
        request.request_id,
        undefined,
        new Error("Render bridge timed out"),
      );
    }, request.timeout_ms);
    const pending: PendingRender = {
      abortListener,
      closeListener: undefined,
      messageListener: undefined,
      port: undefined,
      reject,
      request,
      resolve,
      settled: false,
      signal,
      timeout,
    };
    this.#pending.set(request.request_id, pending);
    signal.addEventListener("abort", abortListener, { once: true });
    try {
      this.#dependencies.publish(
        utilityEventSchema.parse({
          grant_scope: payload.grant_scope,
          request,
          request_id: request.request_id,
          schema_version: 1,
          task_id: request.task_id,
          timestamp: this.#dependencies.clock.now().toISOString(),
          type: "render.requested",
        }),
      );
    } catch (error) {
      this.#settle(request.request_id, undefined, error);
    }
    return promise;
  }

  attach(commandValue: UtilityCommand, port: UtilityBridgeMessagePort): void {
    const command = utilityCommandSchema.parse(commandValue);
    if (command.type !== "render.bridge") {
      closePort(port);
      throw new TypeError("Expected render.bridge command");
    }
    const pending = this.#pending.get(command.request_id);
    if (pending === undefined) {
      closePort(port);
      throw new Error("Unknown render bridge request");
    }
    if (pending.port !== undefined) {
      closePort(port);
      throw new Error("Duplicate render bridge attachment");
    }
    if (
      command.correlation_id !== pending.request.correlation_id ||
      command.task_id !== pending.request.task_id
    ) {
      closePort(port);
      this.#settle(
        command.request_id,
        undefined,
        new Error("Render bridge ownership mismatch"),
      );
      return;
    }

    const messageListener: PortListener = (value) => {
      this.#handleTerminal(command.request_id, value);
    };
    const closeListener: PortListener = () => {
      this.#settle(
        command.request_id,
        undefined,
        new Error("Render bridge closed"),
      );
    };
    pending.port = port;
    pending.messageListener = messageListener;
    pending.closeListener = closeListener;
    port.on("message", messageListener);
    port.on("close", closeListener);
    port.start();
  }

  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    for (const requestId of [...this.#pending.keys()]) {
      this.#settle(
        requestId,
        undefined,
        new Error("Utility render bridge disposed"),
      );
    }
  }

  #handleTerminal(requestId: string, value: unknown): void {
    const pending = this.#pending.get(requestId);
    if (pending === undefined) {
      return;
    }
    let terminal;
    try {
      const event =
        value !== null &&
        typeof value === "object" &&
        "data" in value
          ? value.data
          : undefined;
      terminal = renderBridgeTerminalSchema.parse(event);
    } catch {
      this.#settle(
        requestId,
        undefined,
        new Error("Invalid render bridge terminal"),
      );
      return;
    }
    if (terminal.request_id !== requestId) {
      this.#settle(
        requestId,
        undefined,
        new Error("Render bridge ownership mismatch"),
      );
      return;
    }
    if (terminal.type === "render.failed") {
      if (
        terminal.correlation_id !== pending.request.correlation_id ||
        terminal.task_id !== pending.request.task_id
      ) {
        this.#settle(
          requestId,
          undefined,
          new Error("Render bridge ownership mismatch"),
        );
      } else {
        this.#settle(
          requestId,
          undefined,
          new Error(terminal.error.code === "RENDER_FAILED" && terminal.error.message === missingGlyphMessage
            ? missingGlyphMessage : "Render bridge failed"),
        );
      }
      return;
    }
    const result = terminal.result;
    if (
      result.correlation_id !== pending.request.correlation_id ||
      result.task_id !== pending.request.task_id ||
      result.width !== pending.request.expected_canvas.width ||
      result.height !== pending.request.expected_canvas.height ||
      result.png.byteLength > pending.request.max_png_bytes
    ) {
      this.#settle(
        requestId,
        undefined,
        new Error("Render bridge ownership mismatch"),
      );
      return;
    }
    this.#settle(requestId, copyRenderResult(result), undefined);
  }

  #settle(
    requestId: string,
    result: RenderResult | undefined,
    error: unknown,
  ): void {
    const pending = this.#pending.get(requestId);
    if (pending === undefined || pending.settled) {
      return;
    }
    pending.settled = true;
    this.#pending.delete(requestId);
    this.#dependencies.timer.clearTimeout(pending.timeout);
    pending.signal.removeEventListener("abort", pending.abortListener);
    if (pending.port !== undefined) {
      if (pending.messageListener !== undefined) {
        pending.port.off("message", pending.messageListener);
      }
      if (pending.closeListener !== undefined) {
        pending.port.off("close", pending.closeListener);
      }
      closePort(pending.port);
    }
    if (result !== undefined) {
      pending.resolve(result);
    } else {
      pending.reject(error);
    }
  }
}

export interface PreviewServiceDependencies {
  readonly artifactStore: {
    put(
      input: ArtifactPutRequest,
      signal: AbortSignal,
    ): Promise<ArtifactRecord>;
  };
  readonly bridge: UtilityRenderBridgePort;
  readonly bundleLoader: {
    load(
      id: string,
      version: string,
      digest: string,
      signal?: AbortSignal,
    ): Promise<{ readonly manifest: unknown }>;
  };
  readonly clock: { now(): Date };
  readonly ids: {
    nextCorrelationId(): string;
    nextPreviewId(): string;
    nextRenderRequestId(): string;
  };
  readonly previewTtlMs: number;
  readonly resourceResolver: {
    resolve: NonNullable<TemplateRenderServiceDependencies["resourceResolver"]>["resolve"];
  };
  readonly templateRenderer?: {
    execute(
      input: RenderUseCaseRequest,
      signal: AbortSignal,
      prepared?: boolean,
    ): Promise<VerifiedTemplateRender>;
  };
}

export class PreviewService {
  readonly #dependencies: PreviewServiceDependencies;
  readonly #templateRenderer: {
    execute(
      input: RenderUseCaseRequest,
      signal: AbortSignal,
      prepared?: boolean,
    ): Promise<VerifiedTemplateRender>;
  };

  constructor(dependencies: PreviewServiceDependencies) {
    if (
      !Number.isSafeInteger(dependencies.previewTtlMs) ||
      dependencies.previewTtlMs <= 0
    ) {
      throw new TypeError("Invalid preview TTL");
    }
    this.#dependencies = dependencies;
    this.#templateRenderer = dependencies.templateRenderer ??
      new TemplateRenderService({
        bridge: dependencies.bridge,
        bundleLoader: dependencies.bundleLoader,
        ids: dependencies.ids,
        resourceResolver: dependencies.resourceResolver,
      });
  }

  async render(
    input: RenderUseCaseRequest,
    signal: AbortSignal,
  ): Promise<PreviewRef> {
    const operation = preparePreviewRenderOperation(input, signal);
    const intent = operation.input;
    const { bytes, digest } = await this.#templateRenderer.execute(
      operation.input,
      operation.signal,
      true,
    );
    const path = relativeArtifactPathSchema.parse(
      `previews/${digest}.png`,
    );
    const record = artifactRecordSchema.parse(
      await this.#dependencies.artifactStore.put(
        {
          bytes: new Uint8Array(bytes),
          kind: "preview",
          path,
          task_id: intent.task_id,
        },
        operation.signal,
      ),
    );
    if (
      record.kind !== "preview" ||
      record.path !== path ||
      record.sha256 !== digest ||
      record.size !== bytes.byteLength ||
      record.task_id !== intent.task_id
    ) {
      throw new TypeError("Preview artifact publication is invalid");
    }
    const now = this.#dependencies.clock.now().getTime();
    const expiresAt = now + this.#dependencies.previewTtlMs;
    if (
      !Number.isSafeInteger(now) ||
      !Number.isSafeInteger(expiresAt) ||
      expiresAt <= now
    ) {
      throw new TypeError("Preview expiry is invalid");
    }
    return previewRefSchema.parse({
      digest,
      expires_at: new Date(expiresAt).toISOString(),
      id: this.#dependencies.ids.nextPreviewId(),
      schema_version: 1,
      task_id: intent.task_id,
    });
  }
}

function copyRenderResult(result: RenderResult): RenderResult {
  const png = new Uint8Array(result.png.byteLength);
  png.set(new Uint8Array(result.png));
  return {
    ...result,
    diagnostics: result.diagnostics.map((diagnostic) => ({ ...diagnostic })),
    ...(result.text_measurements === undefined ? {} : { text_measurements: structuredClone(result.text_measurements) }),
    png: png.buffer,
  };
}

function closePort(port: UtilityBridgeMessagePort): void {
  try {
    port.close();
  } catch {
    // Settlement already removed all externally reachable ownership.
  }
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("Preview was cancelled", "AbortError");
}
