import type {
  CredentialLease,
  CredentialPurpose,
  CredentialRef,
  CredentialResolverPort,
} from "@onepix/model-ports";
import {
  utilityCommandSchema,
  type UtilityCommand,
} from "@onepix/contracts";

import {
  createCredentialResolveRequest,
  credentialBridgeCommandSchema,
  credentialBridgeRequestIdSchema,
  credentialBridgeRequestSchema,
  credentialBridgeResponseSchema,
  type CredentialBridgeMessagePort,
} from "../../shared/provider-credential-bridge.js";

const MAX_REQUESTS_PER_PORT = 4_096;
const MAX_PENDING_REQUESTS = 64;

type PortListener = (...args: unknown[]) => void;

export interface CredentialBridgeClientTimer {
  clearTimeout(handle: unknown): void;
  setTimeout(callback: () => void, delayMs: number): unknown;
}

export interface ProviderCredentialBridgeClientDependencies {
  readonly nextRequestId: () => string;
  readonly removalReservations?: {
    trackCredential(reference: CredentialRef): () => void;
  };
  readonly requestTimeoutMs: number;
  readonly timer: CredentialBridgeClientTimer;
}

interface PendingCredentialRequest {
  readonly abortListener: () => void;
  readonly reject: (error: unknown) => void;
  readonly releaseReference: () => void;
  readonly resolve: (lease: CredentialLease) => void;
  readonly signal: AbortSignal;
  readonly timeout: unknown;
}

export class ProviderCredentialBridgeError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "ProviderCredentialBridgeError";
  }
}

export class ProviderCredentialBridgeClient implements CredentialResolverPort {
  readonly #dependencies: ProviderCredentialBridgeClientDependencies;
  readonly #issuedRequestIds = new Set<string>();
  readonly #liveLeaseRevokers = new Set<() => void>();
  readonly #pending = new Map<string, PendingCredentialRequest>();
  #closeListener: PortListener | undefined;
  #disposed = false;
  #messageListener: PortListener | undefined;
  #port: CredentialBridgeMessagePort | undefined;

  constructor(dependencies: ProviderCredentialBridgeClientDependencies) {
    if (
      !Number.isSafeInteger(dependencies.requestTimeoutMs) ||
      dependencies.requestTimeoutMs <= 0
    ) {
      throw new TypeError("Invalid credential bridge timeout");
    }
    this.#dependencies = dependencies;
  }

  attach(commandValue: UtilityCommand, port: CredentialBridgeMessagePort): void {
    let command;
    try {
      command = credentialBridgeCommandSchema.parse(commandValue);
      utilityCommandSchema.parse(command);
    } catch (error) {
      closePort(port);
      throw error;
    }
    if (this.#disposed) {
      closePort(port);
      throw bridgeError(
        "CREDENTIAL_BRIDGE_DISPOSED",
        "Provider credential bridge is disposed",
      );
    }
    if (this.#port !== undefined) {
      closePort(port);
      throw bridgeError(
        "CREDENTIAL_BRIDGE_ATTACHED",
        "Provider credential bridge is already attached",
      );
    }

    const messageListener: PortListener = (event) => {
      this.#handleResponse(messageData(event));
    };
    const closeListener: PortListener = () => {
      this.#terminate(
        bridgeError(
          "CREDENTIAL_BRIDGE_CLOSED",
          "Provider credential bridge closed",
        ),
        false,
      );
    };
    this.#port = port;
    this.#messageListener = messageListener;
    this.#closeListener = closeListener;
    try {
      port.on("message", messageListener);
      port.on("close", closeListener);
      port.start();
    } catch (error) {
      this.#terminate(
        bridgeError(
          "CREDENTIAL_BRIDGE_CLOSED",
          "Provider credential bridge closed",
        ),
        true,
      );
      throw error;
    }
  }

  resolve(
    reference: CredentialRef,
    purpose: CredentialPurpose,
    signal: AbortSignal,
  ): Promise<CredentialLease> {
    if (this.#disposed) {
      return Promise.reject(bridgeError(
        "CREDENTIAL_BRIDGE_DISPOSED",
        "Provider credential bridge is disposed",
      ));
    }
    if (this.#port === undefined) {
      return Promise.reject(bridgeError(
        "CREDENTIAL_BRIDGE_UNAVAILABLE",
        "Provider credential bridge is unavailable",
      ));
    }
    if (signal.aborted) return Promise.reject(abortError());
    if (this.#pending.size >= MAX_PENDING_REQUESTS) {
      return Promise.reject(bridgeError(
        "CREDENTIAL_REQUEST_LIMIT",
        "Provider credential request limit reached",
      ));
    }
    if (this.#issuedRequestIds.size >= MAX_REQUESTS_PER_PORT) {
      return Promise.reject(bridgeError(
        "CREDENTIAL_REQUEST_LIMIT",
        "Provider credential request limit reached",
      ));
    }

    let requestId: string;
    let request;
    try {
      requestId = credentialBridgeRequestIdSchema.parse(
        this.#dependencies.nextRequestId(),
      );
      request = createCredentialResolveRequest(requestId, reference, purpose);
    } catch {
      return Promise.reject(bridgeError(
        "CREDENTIAL_INVALID",
        "Provider credential request is invalid",
      ));
    }
    if (this.#issuedRequestIds.has(requestId)) {
      return Promise.reject(bridgeError(
        "CREDENTIAL_REQUEST_ID_REUSED",
        "Provider credential request ID was reused",
      ));
    }
    this.#issuedRequestIds.add(requestId);

    let releaseReference: () => void;
    try {
      releaseReference = this.#dependencies.removalReservations
        ?.trackCredential(reference) ?? (() => undefined);
    } catch {
      return Promise.reject(bridgeError(
        "CREDENTIAL_REMOVAL_RESERVED",
        "Provider credential operation failed",
      ));
    }

    let resolvePromise!: (lease: CredentialLease) => void;
    let rejectPromise!: (error: unknown) => void;
    const promise = new Promise<CredentialLease>((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });
    const abortListener = (): void => {
      this.#rejectPending(requestId, abortError(), true);
    };
    let timeout: unknown;
    try {
      timeout = this.#dependencies.timer.setTimeout(() => {
        this.#rejectPending(
          requestId,
          bridgeError(
            "CREDENTIAL_TIMEOUT",
            "Provider credential request timed out",
          ),
          true,
        );
      }, this.#dependencies.requestTimeoutMs);
    } catch {
      releaseReference();
      return Promise.reject(bridgeError(
        "CREDENTIAL_BRIDGE_UNAVAILABLE",
        "Provider credential bridge is unavailable",
      ));
    }
    const pending: PendingCredentialRequest = {
      abortListener,
      reject: rejectPromise,
      releaseReference,
      resolve: resolvePromise,
      signal,
      timeout,
    };
    this.#pending.set(requestId, pending);
    signal.addEventListener("abort", abortListener, { once: true });
    try {
      this.#port.postMessage(request);
    } catch {
      this.#rejectPending(
        requestId,
        bridgeError(
          "CREDENTIAL_BRIDGE_CLOSED",
          "Provider credential bridge closed",
        ),
        false,
      );
    }
    return promise;
  }

  dispose(): void {
    this.#terminate(
      bridgeError(
        "CREDENTIAL_BRIDGE_DISPOSED",
        "Provider credential bridge is disposed",
      ),
      true,
    );
  }

  #handleResponse(value: unknown): void {
    const secretCandidate = receivedSecret(value);
    const parsed = credentialBridgeResponseSchema.safeParse(value);
    if (!parsed.success) {
      secretCandidate?.fill(0);
      this.#terminate(
        bridgeError(
          "CREDENTIAL_PROTOCOL_ERROR",
          "Provider credential bridge protocol failed",
        ),
        true,
      );
      return;
    }

    const pending = this.#takePending(parsed.data.request_id);
    if (pending === undefined) {
      if (parsed.data.type === "credential.resolved") {
        parsed.data.secret.fill(0);
      }
      return;
    }
    if (parsed.data.type === "credential.failed") {
      pending.releaseReference();
      pending.reject(bridgeError(
        parsed.data.error.code,
        "Provider credential operation failed",
      ));
      return;
    }
    const tracked = revocableSingleUseLease(
      parsed.data.secret,
      () => {
        this.#liveLeaseRevokers.delete(tracked.revoke);
        pending.releaseReference();
      },
    );
    this.#liveLeaseRevokers.add(tracked.revoke);
    pending.resolve(tracked.lease);
  }

  #rejectPending(
    requestId: string,
    error: ProviderCredentialBridgeError | DOMException,
    sendCancellation: boolean,
  ): void {
    const pending = this.#takePending(requestId);
    if (pending === undefined) return;
    pending.releaseReference();
    if (sendCancellation) {
      try {
        this.#port?.postMessage(credentialBridgeRequestSchema.parse({
          request_id: requestId,
          type: "credential.cancel",
        }));
      } catch {
        // The local settlement remains authoritative after transport failure.
      }
    }
    pending.reject(error);
  }

  #takePending(requestId: string): PendingCredentialRequest | undefined {
    const pending = this.#pending.get(requestId);
    if (pending === undefined) return undefined;
    this.#pending.delete(requestId);
    try {
      this.#dependencies.timer.clearTimeout(pending.timeout);
    } catch {
      // Request settlement still owns listener and secret cleanup.
    }
    pending.signal.removeEventListener("abort", pending.abortListener);
    return pending;
  }

  #terminate(error: ProviderCredentialBridgeError, close: boolean): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const port = this.#port;
    this.#port = undefined;
    if (port !== undefined) {
      if (this.#messageListener !== undefined) {
        port.off("message", this.#messageListener);
      }
      if (this.#closeListener !== undefined) {
        port.off("close", this.#closeListener);
      }
    }
    this.#messageListener = undefined;
    this.#closeListener = undefined;
    for (const requestId of [...this.#pending.keys()]) {
      const pending = this.#takePending(requestId);
      if (pending !== undefined) {
        pending.releaseReference();
        pending.reject(error);
      }
    }
    for (const revoke of this.#liveLeaseRevokers) revoke();
    this.#liveLeaseRevokers.clear();
    if (close && port !== undefined) closePort(port);
  }
}

export function revocableSingleUseLease(
  secret: Uint8Array,
  onClose: () => void,
): { readonly lease: CredentialLease; readonly revoke: () => void } {
  let state: "active" | "available" | "revoked" | "used" = "available";
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    onClose();
  };
  const revoke = (): void => {
    if (state !== "available") return;
    state = "revoked";
    secret.fill(0);
    close();
  };
  const lease = Object.freeze({
    async use<T>(
      consumer: (value: Uint8Array) => Promise<T>,
    ): Promise<T> {
      if (state === "revoked") {
        throw bridgeError(
          "CREDENTIAL_LEASE_REVOKED",
          "Provider credential lease was revoked",
        );
      }
      if (state !== "available") {
        throw bridgeError(
          "CREDENTIAL_LEASE_USED",
          "Provider credential lease was already used",
        );
      }
      state = "active";
      try {
        return await consumer(secret);
      } finally {
        secret.fill(0);
        state = "used";
        close();
      }
    },
  });
  return { lease, revoke };
}

function receivedSecret(value: unknown): Uint8Array | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const secret = Reflect.get(value, "secret");
  return secret instanceof Uint8Array ? secret : undefined;
}

function messageData(value: unknown): unknown {
  return value !== null && typeof value === "object" && "data" in value
    ? Reflect.get(value, "data")
    : undefined;
}

function abortError(): DOMException {
  return new DOMException("Provider credential request was cancelled", "AbortError");
}

function bridgeError(
  code: string,
  message: string,
): ProviderCredentialBridgeError {
  return new ProviderCredentialBridgeError(code, message);
}

function closePort(port: CredentialBridgeMessagePort): void {
  try {
    port.close();
  } catch {
    // Listener ownership is already detached.
  }
}
