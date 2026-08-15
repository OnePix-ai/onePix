import * as contracts from "@onepix/contracts";
import type {
  CredentialPurpose,
  CredentialRef,
  ProviderProfileId,
} from "@onepix/model-ports";
import { describe, expect, it, vi } from "vitest";

import {
  credentialBridgeRequestSchema,
  credentialBridgeResponseSchema,
  createCredentialBridgeCommand,
  type CredentialBridgeMessagePort,
} from "../src/shared/provider-credential-bridge.js";
import {
  ProviderCredentialBridgeHost,
  openProviderCredentialBridgeGeneration,
} from "../src/main/provider-credential-bridge-host.js";
import {
  ProviderCredentialBridgeClient,
  type CredentialBridgeClientTimer,
} from "../src/utility/provider/credential-bridge-client.js";
import { ProviderRemovalReservationBarrier } from
  "../src/utility/provider/profile-references.js";

const CREDENTIAL_REF =
  "credential_01j00000000000000000000000" as CredentialRef;
const PROFILE_ID =
  "provider_profile_01j00000000000000000000000" as ProviderProfileId;
const PURPOSE: CredentialPurpose = {
  authorization: "bearer",
  kind: "provider-http",
  profile_id: PROFILE_ID,
  provider_id: "openai-compatible",
};
const API_KEY_PURPOSE: CredentialPurpose = {
  ...PURPOSE,
  authorization: "api-key",
};
const KLING_PURPOSE: CredentialPurpose = {
  authorization: "bearer",
  kind: "provider-http",
  profile_id: PROFILE_ID,
  provider_id: "kling",
};
const BRIDGE_COMMAND = createCredentialBridgeCommand(
  "credential_bridge_01j00000000000000000000000",
  { now: () => new Date("2026-07-29T00:00:00.000Z") },
);
const REQUEST_IDS = [
  "credential_request_01j00000000000000000000000",
  "credential_request_01j00000000000000000000001",
  "credential_request_01j00000000000000000000002",
  "credential_request_01j00000000000000000000003",
] as const;

type PortListener = (...args: unknown[]) => void;

class LoopbackPort implements CredentialBridgeMessagePort {
  readonly listeners = {
    close: new Set<PortListener>(),
    message: new Set<PortListener>(),
  };
  readonly posted: unknown[] = [];
  readonly transfers: Array<readonly ArrayBuffer[]> = [];
  closed = false;
  failPost = false;
  failRegistration: Error | undefined;
  peer: LoopbackPort | undefined;

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const listener of [...this.listeners.close]) listener();
    const peer = this.peer;
    if (peer !== undefined && !peer.closed) {
      peer.closed = true;
      for (const listener of [...peer.listeners.close]) listener();
    }
  }

  emitMessage(data: unknown): void {
    for (const listener of [...this.listeners.message]) listener({ data });
  }

  listenerCount(): number {
    return this.listeners.close.size + this.listeners.message.size;
  }

  off(event: "close" | "message", listener: PortListener): void {
    this.listeners[event].delete(listener);
  }

  on(event: "close" | "message", listener: PortListener): void {
    if (this.failRegistration !== undefined) {
      throw this.failRegistration;
    }
    this.listeners[event].add(listener);
  }

  postMessage(message: unknown, transfer: readonly ArrayBuffer[] = []): void {
    if (this.closed || this.peer === undefined) {
      throw new Error("bridge transport failed with provider-secret");
    }
    this.posted.push(message);
    this.transfers.push(transfer);
    if (this.failPost) {
      throw new Error("bridge transport failed with provider-secret");
    }
    const delivered = structuredClone(message, { transfer: [...transfer] });
    queueMicrotask(() => this.peer?.emitMessage(delivered));
  }

  start(): void {}
}

class ManualTimer implements CredentialBridgeClientTimer {
  readonly scheduled: Array<{
    callback: () => void;
    cleared: boolean;
    delayMs: number;
    id: number;
  }> = [];
  #nextId = 1;

  clearTimeout(handle: unknown): void {
    const item = this.scheduled.find(({ id }) => id === handle);
    if (item !== undefined) item.cleared = true;
  }

  runNext(): void {
    const item = this.scheduled.find(({ cleared }) => !cleared);
    if (item === undefined) throw new Error("No timer scheduled");
    item.cleared = true;
    item.callback();
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    const id = this.#nextId++;
    this.scheduled.push({ callback, cleared: false, delayMs, id });
    return id;
  }
}

function channel(): { hostPort: LoopbackPort; utilityPort: LoopbackPort } {
  const hostPort = new LoopbackPort();
  const utilityPort = new LoopbackPort();
  hostPort.peer = utilityPort;
  utilityPort.peer = hostPort;
  return { hostPort, utilityPort };
}

function ids(values: readonly string[] = REQUEST_IDS): () => string {
  let index = 0;
  return () => values[index++] ?? values.at(-1)!;
}

function createClient(
  port: CredentialBridgeMessagePort,
  timer = new ManualTimer(),
  nextRequestId = ids(),
  removalReservations?: ProviderRemovalReservationBarrier,
): ProviderCredentialBridgeClient {
  const client = new ProviderCredentialBridgeClient({
    nextRequestId,
    requestTimeoutMs: 5_000,
    ...(removalReservations === undefined
      ? {}
      : { removalReservations }),
    timer,
  });
  client.attach(BRIDGE_COMMAND, port);
  return client;
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
}

describe("provider credential bridge protocol", () => {
  it("serializes pending and leased credential resolution against removal", async () => {
    let resolveSecret: ((bytes: Uint8Array) => void) | undefined;
    const reservations = new ProviderRemovalReservationBarrier({
      nextReservationId: () =>
        "provider_removal_01j00000000000000000000000",
      references: {
        async hasCredentialReferences() { return false; },
        async hasProfileReferences() { return false; },
      },
      reservationTimeoutMs: 5_000,
      timer: {
        clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
        setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
      },
    });
    const ports = channel();
    const host = new ProviderCredentialBridgeHost({
      async resolve() {
        return await new Promise<Uint8Array>((resolve) => {
          resolveSecret = resolve;
        });
      },
    });
    host.attach(ports.hostPort);
    const client = createClient(
      ports.utilityPort,
      new ManualTimer(),
      ids(),
      reservations,
    );

    const pending = client.resolve(
      CREDENTIAL_REF,
      PURPOSE,
      new AbortController().signal,
    );
    await settle();
    await expect(reservations.reserveCredential(CREDENTIAL_REF, []))
      .resolves.toEqual({ referenced: true });

    resolveSecret?.(new TextEncoder().encode("provider-secret"));
    const lease = await pending;
    await expect(reservations.reserveCredential(CREDENTIAL_REF, []))
      .resolves.toEqual({ referenced: true });
    await lease.use(async () => undefined);

    const reserved = await reservations.reserveCredential(CREDENTIAL_REF, []);
    expect(reserved.referenced).toBe(false);
    await expect(client.resolve(
      CREDENTIAL_REF,
      PURPOSE,
      new AbortController().signal,
    )).rejects.toMatchObject({ code: "CREDENTIAL_REMOVAL_RESERVED" });
    reservations.release(reserved.reservation_id!);
    client.dispose();
    host.dispose();
  });

  it("accepts only exact bounded Main/Utility messages and is not publicly exported", () => {
    expect(credentialBridgeRequestSchema.parse({
      purpose: PURPOSE,
      reference: CREDENTIAL_REF,
      request_id: REQUEST_IDS[0],
      type: "credential.resolve",
    })).toEqual({
      purpose: PURPOSE,
      reference: CREDENTIAL_REF,
      request_id: REQUEST_IDS[0],
      type: "credential.resolve",
    });
    expect(credentialBridgeRequestSchema.parse({
      purpose: API_KEY_PURPOSE,
      reference: CREDENTIAL_REF,
      request_id: REQUEST_IDS[1],
      type: "credential.resolve",
    })).toEqual({
      purpose: API_KEY_PURPOSE,
      reference: CREDENTIAL_REF,
      request_id: REQUEST_IDS[1],
      type: "credential.resolve",
    });
    expect(() => credentialBridgeRequestSchema.parse({
      purpose: PURPOSE,
      reference: CREDENTIAL_REF,
      request_id: REQUEST_IDS[0],
      secret: "provider-secret",
      type: "credential.resolve",
    })).toThrow();
    expect(() => credentialBridgeRequestSchema.parse({
      request_id: "x".repeat(129),
      type: "credential.cancel",
    })).toThrow();
    expect(() => credentialBridgeResponseSchema.parse({
      request_id: REQUEST_IDS[0],
      secret: new Uint8Array([1]),
      type: "credential.resolved",
      unexpected: true,
    })).toThrow();
    expect(() => credentialBridgeResponseSchema.parse({
      request_id: REQUEST_IDS[0],
      secret: Uint8Array.of(0xc3, 0x28),
      type: "credential.resolved",
    })).toThrow();
    expect(() => createCredentialBridgeCommand(
      "credential_bridge_unbounded",
      { now: () => new Date("2026-07-29T00:00:00.000Z") },
    )).toThrow();
    expect(Reflect.has(contracts, "credentialBridgeRequestSchema")).toBe(false);
    expect(Reflect.has(contracts, "ProviderCredentialBridgeClient")).toBe(false);
  });

  it("transfers one secret lease without placing bytes in UtilityCommand or events", async () => {
    const source = new TextEncoder().encode("provider-secret");
    const resolveCalls: unknown[] = [];
    const ports = channel();
    const host = new ProviderCredentialBridgeHost({
      async resolve(reference, purpose) {
        resolveCalls.push({ purpose, reference });
        return source;
      },
    });
    host.attach(ports.hostPort);
    const client = createClient(ports.utilityPort);
    const events: unknown[] = [];

    const lease = await client.resolve(
      CREDENTIAL_REF,
      PURPOSE,
      new AbortController().signal,
    );
    const callbackResult = { ok: true };
    await expect(lease.use(async (bytes) => {
      expect(new TextDecoder().decode(bytes)).toBe("provider-secret");
      return callbackResult;
    })).resolves.toBe(callbackResult);

    expect(resolveCalls).toEqual([{ reference: CREDENTIAL_REF, purpose: PURPOSE }]);
    expect([...source]).toEqual(new Array(source.byteLength).fill(0));
    expect(JSON.stringify([BRIDGE_COMMAND])).not.toContain("provider-secret");
    expect(JSON.stringify(events)).not.toContain("provider-secret");
    client.dispose();
    host.dispose();
  });

  it("reports only the exact credential reference while a bridge resolution is pending", async () => {
    let release: ((bytes: Uint8Array) => void) | undefined;
    const ports = channel();
    const host = new ProviderCredentialBridgeHost({
      async resolve() {
        return await new Promise<Uint8Array>((resolve) => {
          release = resolve;
        });
      },
    });
    host.attach(ports.hostPort);
    const client = createClient(ports.utilityPort);

    const pendingLease = client.resolve(
      CREDENTIAL_REF,
      PURPOSE,
      new AbortController().signal,
    );
    await settle();

    expect(host.hasPendingReference(CREDENTIAL_REF)).toBe(true);
    expect(host.hasPendingReference(
      "credential_01j00000000000000000000999" as CredentialRef,
    )).toBe(false);

    release?.(new TextEncoder().encode("provider-secret"));
    const lease = await pendingLease;
    await lease.use(async () => undefined);
    expect(host.hasPendingReference(CREDENTIAL_REF)).toBe(false);
    client.dispose();
    host.dispose();
  });

  it("transfers a Kling envelope as opaque lease bytes and wipes every bridge copy", async () => {
    const envelope = new TextEncoder().encode(
      '{"access_key":"fixture-access","kind":"kling-access-secret","schema_version":1,"secret_key":"fixture-secret"}',
    );
    const ports = channel();
    const host = new ProviderCredentialBridgeHost({
      async resolve(_reference, purpose) {
        expect(purpose).toEqual(KLING_PURPOSE);
        return envelope;
      },
    });
    host.attach(ports.hostPort);
    const client = createClient(ports.utilityPort);

    const lease = await client.resolve(
      CREDENTIAL_REF,
      KLING_PURPOSE,
      new AbortController().signal,
    );
    let leased: Uint8Array | undefined;
    await lease.use(async (bytes) => {
      leased = bytes;
      expect(new TextDecoder("utf-8", { fatal: true }).decode(bytes)).toContain(
        '"kind":"kling-access-secret"',
      );
    });

    expect([...envelope]).toEqual(new Array(envelope.byteLength).fill(0));
    expect([...(leased ?? [])]).toEqual(new Array(leased?.byteLength ?? 0).fill(0));
    expect(JSON.stringify([BRIDGE_COMMAND, ports.hostPort.posted])).not.toMatch(
      /fixture-access|fixture-secret/u,
    );
    client.dispose();
    host.dispose();
  });

  it("sanitizes unknown refs and exact purpose identity mismatches", async () => {
    const ports = channel();
    const host = new ProviderCredentialBridgeHost({
      async resolve(reference, purpose) {
        if (
          reference !== CREDENTIAL_REF ||
          purpose.authorization !== PURPOSE.authorization ||
          purpose.profile_id !== PURPOSE.profile_id ||
          purpose.provider_id !== PURPOSE.provider_id
        ) {
          throw Object.assign(
            new Error("provider-secret at /private/provider-credentials.bin"),
            { code: reference === CREDENTIAL_REF ? "CREDENTIAL_INVALID" : "CREDENTIAL_NOT_FOUND" },
          );
        }
        return new TextEncoder().encode("provider-secret");
      },
    });
    host.attach(ports.hostPort);
    const client = createClient(ports.utilityPort);
    const signal = new AbortController().signal;

    await expect(client.resolve(
      "credential_01j00000000000000000000999" as CredentialRef,
      PURPOSE,
      signal,
    )).rejects.toMatchObject({
      code: "CREDENTIAL_NOT_FOUND",
      message: "Provider credential operation failed",
    });
    await expect(client.resolve(
      CREDENTIAL_REF,
      { ...PURPOSE, provider_id: "other-provider" },
      signal,
    )).rejects.toMatchObject({
      code: "CREDENTIAL_INVALID",
      message: "Provider credential operation failed",
    });
    await expect(client.resolve(
      CREDENTIAL_REF,
      {
        ...PURPOSE,
        profile_id:
          "provider_profile_01j00000000000000000000999" as ProviderProfileId,
      },
      signal,
    )).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    await expect(client.resolve(
      CREDENTIAL_REF,
      { ...PURPOSE, authorization: "basic" } as never,
      signal,
    )).rejects.toMatchObject({ code: "CREDENTIAL_INVALID" });
    expect(JSON.stringify(ports.hostPort.posted)).not.toContain("provider-secret");
  });

  it("settles cancellation and timeout races once, sends cancellation, and zeros late source bytes", async () => {
    let releaseFirst!: (bytes: Uint8Array) => void;
    let releaseSecond!: (bytes: Uint8Array) => void;
    let call = 0;
    const ports = channel();
    const host = new ProviderCredentialBridgeHost({
      resolve: async () => new Promise<Uint8Array>((resolve) => {
        call += 1;
        if (call === 1) releaseFirst = resolve;
        else releaseSecond = resolve;
      }),
    });
    host.attach(ports.hostPort);
    const timer = new ManualTimer();
    const client = createClient(ports.utilityPort, timer);
    const abort = new AbortController();

    const cancelled = client.resolve(CREDENTIAL_REF, PURPOSE, abort.signal);
    await settle();
    abort.abort(new Error("provider-secret cancellation reason"));
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    const cancelledSource = new TextEncoder().encode("cancelled-secret");
    releaseFirst(cancelledSource);
    await settle();
    expect([...cancelledSource]).toEqual(new Array(cancelledSource.byteLength).fill(0));

    const timedOut = client.resolve(
      CREDENTIAL_REF,
      PURPOSE,
      new AbortController().signal,
    );
    await settle();
    timer.runNext();
    await expect(timedOut).rejects.toMatchObject({ code: "CREDENTIAL_TIMEOUT" });
    const timedOutSource = new TextEncoder().encode("timed-out-secret");
    releaseSecond(timedOutSource);
    await settle();
    expect([...timedOutSource]).toEqual(new Array(timedOutSource.byteLength).fill(0));
    expect(ports.utilityPort.posted.filter((value) =>
      (value as { type?: string }).type === "credential.cancel"
    )).toHaveLength(2);
  });

  it("releases host capacity immediately when hung resolver calls are cancelled", async () => {
    const ports = channel();
    let resolveCalls = 0;
    const host = new ProviderCredentialBridgeHost({
      resolve: async () => {
        resolveCalls += 1;
        return new Promise<Uint8Array>(() => undefined);
      },
    });
    host.attach(ports.hostPort);

    for (let index = 0; index < 65; index += 1) {
      const requestId =
        `credential_request_${index.toString(36).padStart(26, "0")}`;
      ports.utilityPort.postMessage({
        purpose: PURPOSE,
        reference: CREDENTIAL_REF,
        request_id: requestId,
        type: "credential.resolve",
      });
      ports.utilityPort.postMessage({
        request_id: requestId,
        type: "credential.cancel",
      });
      await settle();
    }

    expect(resolveCalls).toBe(65);
    expect(ports.hostPort.closed).toBe(false);
    expect(ports.utilityPort.closed).toBe(false);
    expect(ports.hostPort.listenerCount()).toBe(2);
    host.dispose();
  });

  it("fails closed on malformed responses and zeros malformed, duplicate, and late bytes", async () => {
    const port = new LoopbackPort();
    port.peer = new LoopbackPort();
    port.peer.peer = port;
    const client = createClient(port);
    const pending = client.resolve(
      CREDENTIAL_REF,
      PURPOSE,
      new AbortController().signal,
    );
    const request = port.posted[0] as { request_id: string };
    const malformedSecret = new TextEncoder().encode("malformed-secret");
    port.emitMessage({
      request_id: request.request_id,
      secret: malformedSecret,
      type: "credential.resolved",
      unexpected: true,
    });
    await expect(pending).rejects.toMatchObject({ code: "CREDENTIAL_PROTOCOL_ERROR" });
    expect([...malformedSecret]).toEqual(new Array(malformedSecret.byteLength).fill(0));
    expect(port.listenerCount()).toBe(0);

    const duplicatePort = new LoopbackPort();
    duplicatePort.peer = new LoopbackPort();
    duplicatePort.peer.peer = duplicatePort;
    const duplicateClient = createClient(duplicatePort);
    const resolution = duplicateClient.resolve(
      CREDENTIAL_REF,
      PURPOSE,
      new AbortController().signal,
    );
    const duplicateRequest = duplicatePort.posted[0] as { request_id: string };
    const delivered = new TextEncoder().encode("provider-secret");
    duplicatePort.emitMessage({
      request_id: duplicateRequest.request_id,
      secret: delivered,
      type: "credential.resolved",
    });
    const lease = await resolution;
    await lease.use(async () => undefined);

    const late = new TextEncoder().encode("late-secret");
    duplicatePort.emitMessage({
      request_id: duplicateRequest.request_id,
      secret: late,
      type: "credential.resolved",
    });
    expect([...late]).toEqual(new Array(late.byteLength).fill(0));
    expect(duplicatePort.listenerCount()).toBe(2);
  });

  it("structured-clones independent bytes and zeros both host copies even when postMessage fails", async () => {
    const successfulSource = new TextEncoder().encode("provider-secret");
    const successful = channel();
    const host = new ProviderCredentialBridgeHost({
      resolve: async () => successfulSource,
    });
    host.attach(successful.hostPort);
    const client = createClient(successful.utilityPort);
    const lease = await client.resolve(
      CREDENTIAL_REF,
      PURPOSE,
      new AbortController().signal,
    );
    const senderBytes = (
      successful.hostPort.posted[0] as { secret: Uint8Array }
    ).secret;
    expect(successful.hostPort.transfers[0]).toEqual([]);
    expect(senderBytes.byteLength).toBe("provider-secret".length);
    expect([...senderBytes]).toEqual(new Array(senderBytes.byteLength).fill(0));
    let receiverBytes: Uint8Array | undefined;
    await lease.use(async (bytes) => {
      receiverBytes = bytes;
      expect(bytes).not.toBe(senderBytes);
      expect(bytes.buffer).not.toBe(senderBytes.buffer);
      expect(new TextDecoder().decode(bytes)).toBe("provider-secret");
    });
    expect(receiverBytes).toBeDefined();
    expect([...(receiverBytes ?? [])]).toEqual(
      new Array(receiverBytes?.byteLength ?? 0).fill(0),
    );
    expect([...successfulSource]).toEqual(new Array(successfulSource.byteLength).fill(0));

    const failedSource = new TextEncoder().encode("post-failure-secret");
    const failed = channel();
    failed.hostPort.failPost = true;
    const failingHost = new ProviderCredentialBridgeHost({
      resolve: async () => failedSource,
    });
    failingHost.attach(failed.hostPort);
    const failingClient = createClient(failed.utilityPort);
    await expect(failingClient.resolve(
      CREDENTIAL_REF,
      PURPOSE,
      new AbortController().signal,
    )).rejects.toMatchObject({ code: "CREDENTIAL_BRIDGE_CLOSED" });
    const failedOutbound = (
      failed.hostPort.posted[0] as { secret: Uint8Array }
    ).secret;
    expect([...failedSource]).toEqual(new Array(failedSource.byteLength).fill(0));
    expect(failedOutbound.byteLength).toBe("post-failure-secret".length);
    expect([...failedOutbound]).toEqual(
      new Array(failedOutbound.byteLength).fill(0),
    );
  });

  it("provides a single-use lease and zeros received bytes for resolve, reject, and sync throw", async () => {
    const port = new LoopbackPort();
    port.peer = new LoopbackPort();
    port.peer.peer = port;
    const client = createClient(port);

    const resolveLeasePromise = client.resolve(
      CREDENTIAL_REF,
      PURPOSE,
      new AbortController().signal,
    );
    const firstRequest = port.posted[0] as { request_id: string };
    const resolvedBytes = new TextEncoder().encode("resolve-secret");
    port.emitMessage({
      request_id: firstRequest.request_id,
      secret: resolvedBytes,
      type: "credential.resolved",
    });
    const resolveLease = await resolveLeasePromise;
    const result = { value: 1 };
    await expect(resolveLease.use(async () => result)).resolves.toBe(result);
    expect([...resolvedBytes]).toEqual(new Array(resolvedBytes.byteLength).fill(0));
    await expect(resolveLease.use(async () => result)).rejects.toMatchObject({
      code: "CREDENTIAL_LEASE_USED",
    });

    const rejectLeasePromise = client.resolve(
      CREDENTIAL_REF,
      PURPOSE,
      new AbortController().signal,
    );
    const secondRequest = port.posted[1] as { request_id: string };
    const rejectedBytes = new TextEncoder().encode("reject-secret");
    port.emitMessage({
      request_id: secondRequest.request_id,
      secret: rejectedBytes,
      type: "credential.resolved",
    });
    const rejectLease = await rejectLeasePromise;
    const rejection = new Error("consumer rejection");
    await expect(rejectLease.use(async () => {
      throw rejection;
    })).rejects.toBe(rejection);
    expect([...rejectedBytes]).toEqual(new Array(rejectedBytes.byteLength).fill(0));

    const throwLeasePromise = client.resolve(
      CREDENTIAL_REF,
      PURPOSE,
      new AbortController().signal,
    );
    const thirdRequest = port.posted[2] as { request_id: string };
    const thrownBytes = new TextEncoder().encode("throw-secret");
    port.emitMessage({
      request_id: thirdRequest.request_id,
      secret: thrownBytes,
      type: "credential.resolved",
    });
    const throwLease = await throwLeasePromise;
    const thrown = new Error("sync throw");
    await expect(throwLease.use((() => {
      throw thrown;
    }) as never)).rejects.toBe(thrown);
    expect([...thrownBytes]).toEqual(new Array(thrownBytes.byteLength).fill(0));
  });

  it("revokes and zeros a resolved but unused lease when the client is disposed", async () => {
    const port = new LoopbackPort();
    port.peer = new LoopbackPort();
    port.peer.peer = port;
    const client = createClient(port);
    const resolution = client.resolve(
      CREDENTIAL_REF,
      PURPOSE,
      new AbortController().signal,
    );
    const request = port.posted[0] as { request_id: string };
    const receivedBytes = new TextEncoder().encode("unused-secret");
    port.emitMessage({
      request_id: request.request_id,
      secret: receivedBytes,
      type: "credential.resolved",
    });
    const lease = await resolution;

    client.dispose();

    expect([...receivedBytes]).toEqual(new Array(receivedBytes.byteLength).fill(0));
    const consumer = vi.fn(async () => undefined);
    await expect(lease.use(consumer)).rejects.toMatchObject({
      code: "CREDENTIAL_LEASE_REVOKED",
    });
    expect(consumer).not.toHaveBeenCalled();
  });

  it("cleans pending requests and listeners on client, host, and port disposal", async () => {
    let release!: (bytes: Uint8Array) => void;
    const ports = channel();
    const host = new ProviderCredentialBridgeHost({
      resolve: async () => new Promise<Uint8Array>((resolve) => {
        release = resolve;
      }),
    });
    host.attach(ports.hostPort);
    const client = createClient(ports.utilityPort);
    const pending = client.resolve(
      CREDENTIAL_REF,
      PURPOSE,
      new AbortController().signal,
    );
    await settle();

    client.dispose();
    client.dispose();
    await expect(pending).rejects.toMatchObject({ code: "CREDENTIAL_BRIDGE_DISPOSED" });
    expect(ports.utilityPort.listenerCount()).toBe(0);
    expect(ports.hostPort.listenerCount()).toBe(0);
    const source = new TextEncoder().encode("disposed-secret");
    release(source);
    await settle();
    expect([...source]).toEqual(new Array(source.byteLength).fill(0));

    const hostOnly = channel();
    const secondHost = new ProviderCredentialBridgeHost({
      resolve: async () => new Uint8Array([1]),
    });
    secondHost.attach(hostOnly.hostPort);
    expect(hostOnly.hostPort.listenerCount()).toBe(2);
    secondHost.dispose();
    secondHost.dispose();
    expect(hostOnly.hostPort.listenerCount()).toBe(0);
    expect(hostOnly.utilityPort.closed).toBe(true);
  });

  it.each(["attach", "transfer"] as const)(
    "closes both generation ports and host listeners when bridge %s setup fails",
    (failure) => {
      const ports = channel();
      let transfers = 0;
      if (failure === "attach") {
        ports.hostPort.failRegistration =
          new Error("credential bridge attach failed");
      }

      expect(() => openProviderCredentialBridgeGeneration({
        command: BRIDGE_COMMAND,
        createChannel: () => ({
          port1: ports.hostPort,
          port2: ports.utilityPort,
        }),
        credentials: {
          resolve: async () => new Uint8Array([1]),
        },
        transfer: () => {
          transfers += 1;
          if (failure === "transfer") {
            throw new Error("credential bridge transfer failed");
          }
        },
      })).toThrow(`credential bridge ${failure} failed`);

      expect(transfers).toBe(failure === "attach" ? 0 : 1);
      expect(ports.hostPort.closed).toBe(true);
      expect(ports.utilityPort.closed).toBe(true);
      expect(ports.hostPort.listenerCount()).toBe(0);
      expect(ports.utilityPort.listenerCount()).toBe(0);
    },
  );

  it("rejects duplicate generated request IDs without replacing the first pending request", async () => {
    const port = new LoopbackPort();
    port.peer = new LoopbackPort();
    port.peer.peer = port;
    const client = createClient(
      port,
      new ManualTimer(),
      vi.fn(() => REQUEST_IDS[0]),
    );
    const first = client.resolve(
      CREDENTIAL_REF,
      PURPOSE,
      new AbortController().signal,
    );

    await expect(client.resolve(
      CREDENTIAL_REF,
      PURPOSE,
      new AbortController().signal,
    )).rejects.toMatchObject({ code: "CREDENTIAL_REQUEST_ID_REUSED" });
    expect(port.posted).toHaveLength(1);
    client.dispose();
    await expect(first).rejects.toMatchObject({ code: "CREDENTIAL_BRIDGE_DISPOSED" });
  });
});
