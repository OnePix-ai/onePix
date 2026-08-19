import type {
  CredentialPurpose,
  CredentialRef,
} from "@onepix/model-ports";

import {
  credentialBridgeFailureCodeSchema,
  credentialBridgeRequestSchema,
  credentialBridgeResponseSchema,
  type CredentialBridgeCommand,
  type CredentialBridgeMessagePort,
  type CredentialBridgeRequest,
} from "../shared/provider-credential-bridge.js";

const MAX_REQUESTS_PER_PORT = 4_096;
const MAX_PENDING_REQUESTS = 64;

export interface ProviderCredentialResolver {
  resolve(
    reference: CredentialRef,
    purpose: CredentialPurpose,
  ): Promise<Uint8Array>;
}

interface CredentialBridgeGenerationPort {
  close(): void;
}

export interface ProviderCredentialBridgeGenerationDependencies {
  readonly command: CredentialBridgeCommand;
  readonly createChannel: () => {
    readonly port1: CredentialBridgeMessagePort;
    readonly port2: CredentialBridgeGenerationPort;
  };
  readonly credentials: ProviderCredentialResolver;
  readonly transfer: (
    command: CredentialBridgeCommand,
    port: CredentialBridgeGenerationPort,
  ) => void;
}

interface PendingHostRequest {
  cancelled: boolean;
  readonly reference: CredentialRef;
}

type PortListener = (...args: unknown[]) => void;

export class ProviderCredentialBridgeHost {
  readonly #credentials: ProviderCredentialResolver;
  readonly #pending = new Map<string, PendingHostRequest>();
  readonly #seenRequestIds = new Set<string>();
  #closeListener: PortListener | undefined;
  #disposed = false;
  #messageListener: PortListener | undefined;
  #port: CredentialBridgeMessagePort | undefined;

  constructor(credentials: ProviderCredentialResolver) {
    this.#credentials = credentials;
  }

  attach(port: CredentialBridgeMessagePort): void {
    if (this.#disposed) {
      closePort(port);
      throw new Error("Provider credential bridge host is disposed");
    }
    if (this.#port !== undefined) {
      closePort(port);
      throw new Error("Provider credential bridge host is already attached");
    }

    const messageListener: PortListener = (event) => {
      this.#handleMessage(messageData(event));
    };
    const closeListener: PortListener = () => {
      this.#dispose(false);
    };
    this.#port = port;
    this.#messageListener = messageListener;
    this.#closeListener = closeListener;
    try {
      port.on("message", messageListener);
      port.on("close", closeListener);
      port.start();
    } catch (error) {
      this.#dispose(true);
      throw error;
    }
  }

  dispose(): void {
    this.#dispose(true);
  }

  hasPendingReference(reference: CredentialRef): boolean {
    return [...this.#pending.values()].some(
      (pending) => !pending.cancelled && pending.reference === reference,
    );
  }

  #handleMessage(value: unknown): void {
    if (this.#disposed) return;
    const parsed = credentialBridgeRequestSchema.safeParse(value);
    if (!parsed.success) {
      this.#dispose(true);
      return;
    }
    if (parsed.data.type === "credential.cancel") {
      const pending = this.#pending.get(parsed.data.request_id);
      if (pending !== undefined) {
        pending.cancelled = true;
        this.#pending.delete(parsed.data.request_id);
      }
      return;
    }
    this.#handleResolve(parsed.data);
  }

  #handleResolve(
    request: Extract<CredentialBridgeRequest, { type: "credential.resolve" }>,
  ): void {
    if (
      this.#pending.size >= MAX_PENDING_REQUESTS ||
      this.#seenRequestIds.size >= MAX_REQUESTS_PER_PORT ||
      this.#seenRequestIds.has(request.request_id)
    ) {
      this.#dispose(true);
      return;
    }
    this.#seenRequestIds.add(request.request_id);
    const pending: PendingHostRequest = {
      cancelled: false,
      reference: request.reference,
    };
    this.#pending.set(request.request_id, pending);
    void this.#resolve(request, pending);
  }

  async #resolve(
    request: Extract<CredentialBridgeRequest, { type: "credential.resolve" }>,
    pending: PendingHostRequest,
  ): Promise<void> {
    let source: Uint8Array | undefined;
    let outbound: Uint8Array<ArrayBuffer> | undefined;
    try {
      source = await this.#credentials.resolve(
        request.reference,
        request.purpose,
      );
      if (
        this.#disposed ||
        pending.cancelled ||
        this.#pending.get(request.request_id) !== pending
      ) {
        return;
      }
      outbound = new Uint8Array(new ArrayBuffer(source.byteLength));
      outbound.set(source);
      const response = credentialBridgeResponseSchema.parse({
        request_id: request.request_id,
        secret: outbound,
        type: "credential.resolved",
      });
      this.#port?.postMessage(response);
    } catch (error) {
      if (
        source === undefined &&
        !this.#disposed &&
        !pending.cancelled &&
        this.#pending.get(request.request_id) === pending
      ) {
        this.#postFailure(request.request_id, error);
      } else if (
        source !== undefined &&
        !pending.cancelled &&
        !this.#disposed
      ) {
        this.#dispose(true);
      }
    } finally {
      source?.fill(0);
      if (outbound !== undefined) {
        outbound.fill(0);
      }
      if (this.#pending.get(request.request_id) === pending) {
        this.#pending.delete(request.request_id);
      }
    }
  }

  #postFailure(requestId: string, error: unknown): void {
    const response = credentialBridgeResponseSchema.parse({
      error: {
        code: credentialFailureCode(error),
        message: "Provider credential operation failed",
      },
      request_id: requestId,
      type: "credential.failed",
    });
    try {
      this.#port?.postMessage(response);
    } catch {
      this.#dispose(true);
    }
  }

  #dispose(close: boolean): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const pending of this.#pending.values()) pending.cancelled = true;
    this.#pending.clear();
    const port = this.#port;
    this.#port = undefined;
    if (port !== undefined) {
      if (this.#messageListener !== undefined) {
        port.off("message", this.#messageListener);
      }
      if (this.#closeListener !== undefined) {
        port.off("close", this.#closeListener);
      }
      if (close) closePort(port);
    }
    this.#messageListener = undefined;
    this.#closeListener = undefined;
  }
}

export function openProviderCredentialBridgeGeneration(
  dependencies: ProviderCredentialBridgeGenerationDependencies,
): ProviderCredentialBridgeHost {
  const host = new ProviderCredentialBridgeHost(dependencies.credentials);
  let channel:
    | ReturnType<ProviderCredentialBridgeGenerationDependencies["createChannel"]>
    | undefined;
  try {
    channel = dependencies.createChannel();
    host.attach(channel.port1);
    dependencies.transfer(dependencies.command, channel.port2);
    return host;
  } catch (error) {
    host.dispose();
    if (channel !== undefined) {
      closeGenerationPort(channel.port1);
      closeGenerationPort(channel.port2);
    }
    throw error;
  }
}

function credentialFailureCode(
  error: unknown,
): ReturnType<typeof credentialBridgeFailureCodeSchema.parse> {
  const code =
    error !== null && typeof error === "object"
      ? Reflect.get(error, "code")
      : undefined;
  const parsed = credentialBridgeFailureCodeSchema.safeParse(code);
  return parsed.success ? parsed.data : "CREDENTIAL_RESOLUTION_FAILED";
}

function messageData(value: unknown): unknown {
  return value !== null && typeof value === "object" && "data" in value
    ? Reflect.get(value, "data")
    : undefined;
}

function closePort(port: CredentialBridgeMessagePort): void {
  try {
    port.close();
  } catch {
    // Listener ownership is already detached.
  }
}

function closeGenerationPort(port: { close(): void }): void {
  try {
    port.close();
  } catch {
    // A transferred or already closed port cannot be reused.
  }
}
