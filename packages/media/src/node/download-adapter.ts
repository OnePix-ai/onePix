import { createHash } from "node:crypto";
import {
  request as httpRequest,
  type ClientRequest,
  type IncomingMessage,
  type RequestOptions,
} from "node:http";
import { request as httpsRequest } from "node:https";
import {
  constants,
  lstat,
  open,
  realpath,
  type FileHandle,
} from "node:fs/promises";
import { isIP } from "node:net";
import { basename, dirname, isAbsolute, resolve } from "node:path";

import type { ArtifactStore } from "@onepix/application";
import type {
  ArtifactRef,
  ResourceRef,
  TaskId,
} from "@onepix/domain";
import { PNG } from "pngjs";

import type {
  MediaDiagnostic,
  MediaDiagnosticCode,
} from "../contracts/diagnostic.js";
import type { IntendedArtifact, MediaJob } from "../contracts/media-job.js";
import type { NormalizedProbe } from "../contracts/probe.js";
import type { ProbeContext } from "./probe-adapter.js";
import {
  MAX_DIRECT_MEDIA_IMAGE_BYTES,
  MAX_DIRECT_MEDIA_VIDEO_BYTES,
} from "./local-output-materializer.js";
import { MAX_SPEECH_AUDIO_BYTES } from "./speech-audio-processor.js";
import {
  isTaskMediaCandidate,
  isTaskMediaWorkspace,
  TaskMediaWorkspace,
  type MediaCandidate,
  type MediaWorkspace,
} from "./workspace.js";

const downloadTimeoutCeilingMs = 120_000;
const terminationFailedDetail = "Media process termination failed";
const headerNamePattern = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;
const mimeTokenPattern = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;
const correlationIdPattern = /^correlation_[a-z0-9]{26}$/u;
const taskIdPattern =
  /^(?:[a-z][a-z0-9_-]*|[0-9]{8}_[0-9]{6}_[a-z0-9]+)$/u;
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const maxVideoResumptions = 2;

interface VideoRange {
  readonly offset: number;
  readonly etag: string;
}

interface OwnedDownloadLimits {
  readonly bytes: number;
  readonly canvasPixels: number;
  readonly redirects: number;
}

let downloadLimits: OwnedDownloadLimits | undefined;
let downloadLimitsPromise: Promise<OwnedDownloadLimits> | undefined;

type DownloadMediaKind = "audio" | "image" | "video";
type DownloadRequestFailureKind = "cancelled" | "timeout" | "transport";
type DownloadInterruptionKind = "cancelled" | "timeout";

export interface DownloadGrant {
  readonly expectedMime: string;
  readonly maxBytes: number;
  readonly mediaKind: DownloadMediaKind;
  readonly requestHeaders?: Readonly<Record<string, string>>;
  readonly resource: ResourceRef;
  readonly source: string;
  readonly timeoutMs: number;
}

export interface DownloadGrantResolver {
  resolve(
    resource: ResourceRef,
    signal: AbortSignal,
  ): Promise<DownloadGrant | undefined>;
}

export interface DownloadDnsResolver {
  resolve(
    hostname: string,
    signal: AbortSignal,
  ): Promise<readonly string[]>;
}

export interface CanonicalDownloadTarget {
  readonly hostHeader: string;
  readonly hostname: string;
  readonly normalizedUrl: string;
  readonly origin: string;
  readonly port: number;
  readonly protocol: "http:" | "https:";
  readonly requestTarget: string;
  readonly serverName?: string;
}

export interface ReviewedDownloadTarget extends CanonicalDownloadTarget {
  readonly addresses: readonly string[];
}

export interface DownloadPolicyPort {
  acceptsConnectedAddress(
    target: ReviewedDownloadTarget,
    address: string,
  ): boolean;
  canonicalize(source: string): CanonicalDownloadTarget;
  canonicalizeRedirect(
    initial: ReviewedDownloadTarget,
    current: ReviewedDownloadTarget,
    location: string,
  ): CanonicalDownloadTarget;
  reviewCanonical(
    canonical: CanonicalDownloadTarget,
    addresses: readonly string[],
  ): ReviewedDownloadTarget;
  reviewRedirect(
    initial: ReviewedDownloadTarget,
    source: string,
    addresses: readonly string[],
  ): ReviewedDownloadTarget;
}

export interface DownloadRequest {
  readonly addresses: readonly string[];
  readonly automaticRedirects: false;
  readonly headers: Readonly<Record<string, string>>;
  readonly hostHeader: string;
  readonly hostname: string;
  readonly method: "GET";
  readonly port: number;
  readonly protocol: "http:" | "https:";
  readonly proxy: false;
  readonly requestTarget: string;
  readonly serverName?: string;
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
}

export interface DownloadHttpResponse {
  readonly body: AsyncIterable<Uint8Array>;
  readonly cancel: () => void;
  readonly connectedAddress: string;
  readonly connectedFamily: "IPv4" | "IPv6";
  readonly rawHeaders: readonly (readonly [string, string])[];
  readonly status: number;
}

export interface DownloadHttpPort {
  request(request: DownloadRequest): Promise<DownloadHttpResponse>;
}

export class NodeDownloadHttpPort implements DownloadHttpPort {
  request(input: DownloadRequest): Promise<DownloadHttpResponse> {
    const address = input.addresses[0];
    const family = address === undefined ? 0 : isIP(address);
    if (
      input.method !== "GET" ||
      input.automaticRedirects !== false ||
      input.proxy !== false ||
      (input.protocol !== "http:" && input.protocol !== "https:") ||
      family === 0 ||
      !Number.isSafeInteger(input.port) ||
      input.port < 1 ||
      input.port > 65_535 ||
      typeof input.hostHeader !== "string" ||
      input.hostHeader.length === 0 ||
      typeof input.requestTarget !== "string" ||
      !input.requestTarget.startsWith("/") ||
      !(input.signal instanceof AbortSignal) ||
      !Number.isSafeInteger(input.timeoutMs) ||
      input.timeoutMs <= 0
    ) return Promise.reject(new DownloadRequestError("transport"));

    return new Promise((resolveRequest, rejectRequest) => {
      let nativeRequest: ClientRequest | undefined;
      let timedOut = false;
      let settled = false;
      const finishError = () => {
        if (settled) return;
        settled = true;
        rejectRequest(new DownloadRequestError(
          input.signal.aborted ? "cancelled" : timedOut ? "timeout" : "transport",
        ));
      };
      const options: RequestOptions = {
        agent: false,
        family,
        headers: { ...input.headers, host: input.hostHeader },
        hostname: address,
        method: "GET",
        path: input.requestTarget,
        port: input.port,
        protocol: input.protocol,
        signal: input.signal,
        ...(input.protocol === "https:"
          ? {
              rejectUnauthorized: true,
              servername: input.serverName,
            }
          : {}),
      };
      const receive = (response: IncomingMessage) => {
        if (settled) {
          response.destroy();
          return;
        }
        const connectedAddress = response.socket.remoteAddress;
        const connectedFamily = response.socket.remoteFamily;
        if (
          connectedAddress === undefined ||
          (connectedFamily !== "IPv4" && connectedFamily !== "IPv6") ||
          response.statusCode === undefined
        ) {
          response.destroy();
          finishError();
          return;
        }
        settled = true;
        const rawHeaders: Array<readonly [string, string]> = [];
        for (let index = 0; index < response.rawHeaders.length; index += 2) {
          const name = response.rawHeaders[index];
          const value = response.rawHeaders[index + 1];
          if (name === undefined || value === undefined) {
            response.destroy();
            rejectRequest(new DownloadRequestError("transport"));
            return;
          }
          rawHeaders.push(Object.freeze([name, value] as const));
        }
        let cancelled = false;
        const cancel = () => {
          if (cancelled) return;
          cancelled = true;
          response.destroy();
          nativeRequest?.destroy();
        };
        resolveRequest(Object.freeze({
          body: nativeResponseBody(response),
          cancel,
          connectedAddress,
          connectedFamily,
          rawHeaders: Object.freeze(rawHeaders),
          status: response.statusCode,
        }));
      };
      try {
        nativeRequest = (input.protocol === "https:" ? httpsRequest : httpRequest)(
          options,
          receive,
        );
        nativeRequest.once("error", finishError);
        nativeRequest.setTimeout(input.timeoutMs, () => {
          timedOut = true;
          nativeRequest?.destroy();
        });
        nativeRequest.end();
      } catch {
        finishError();
      }
    });
  }
}

export interface DownloadTimerHandle {
  dispose(): void;
}

export interface DownloadTimer {
  start(timeoutMs: number, expire: () => void): DownloadTimerHandle;
}

export interface DownloadProbePort {
  probe(path: string, context: ProbeContext): Promise<NormalizedProbe>;
}

export interface DownloadImageDimensions {
  readonly height: number;
  readonly width: number;
}

export interface DownloadImageDecodeContext {
  readonly candidatePath: string;
  readonly candidateRoot: string;
  readonly correlationId: string;
  readonly cwd: string;
  readonly expectedHeight: number;
  readonly expectedWidth: number;
  readonly mime: "image/jpeg" | "image/webp";
  readonly signal: AbortSignal;
}

export interface DownloadImageDecoderPort {
  decodeComplete(
    path: string,
    context: DownloadImageDecodeContext,
  ): Promise<DownloadImageDimensions>;
}

export interface DownloadExecutionContext {
  readonly correlationId: string;
  readonly signal: AbortSignal;
  readonly taskId: TaskId;
  readonly timeoutMs: number;
}

export interface VerifiedDownloadAdapterOptions {
  readonly artifactStore: ArtifactStore;
  readonly context: DownloadExecutionContext;
  readonly grantResolver: DownloadGrantResolver;
  readonly http: DownloadHttpPort;
  readonly imageDecoder: DownloadImageDecoderPort;
  readonly policy: DownloadPolicyPort;
  readonly probeAdapter: DownloadProbePort;
  readonly resolver: DownloadDnsResolver;
  readonly timer: DownloadTimer;
  readonly utilityRoot: string;
  readonly workspaceFactory?: (
    utilityRoot: string,
    taskId: TaskId,
  ) => Promise<MediaWorkspace>;
}

export interface ProviderOutputMaterializationRequest {
  readonly expectedMime: string;
  readonly mediaKind: DownloadMediaKind;
  readonly output: IntendedArtifact;
  readonly source: string;
}

export interface ProviderOutputRetrievalRequest {
  readonly mediaKind: DownloadMediaKind;
  readonly source: string;
}

export interface RetrievedProviderOutput {
  readonly bytes: Uint8Array;
  readonly mimeType:
    | "audio/mpeg"
    | "image/gif"
    | "image/jpeg"
    | "image/png"
    | "image/webp"
    | "video/mp4"
    | "video/quicktime"
    | "video/webm";
}

export class DownloadRequestError extends Error {
  readonly kind: DownloadRequestFailureKind;

  constructor(kind: DownloadRequestFailureKind, message = "Download request failed") {
    super(message);
    this.name = "DownloadRequestError";
    this.kind = kind;
  }
}

export class DownloadExecutionError extends Error {
  readonly diagnostic: MediaDiagnostic;
  readonly preserveWorkspace: boolean;

  constructor(diagnostic: MediaDiagnostic, preserveWorkspace = false) {
    super(diagnostic.detail);
    this.name = "DownloadExecutionError";
    this.diagnostic = diagnostic;
    this.preserveWorkspace = preserveWorkspace;
  }
}

interface OwnedDownloadGrant extends DownloadGrant {
  readonly expectedDigest: string;
  readonly requestHeaders: Readonly<Record<string, string>>;
}

interface OwnedRetrievalGrant {
  readonly expectedDigest?: string;
  readonly expectedMime: string | null;
  readonly maxBytes: number;
  readonly mediaKind: DownloadMediaKind;
  readonly requestHeaders: Readonly<Record<string, string>>;
  readonly source: string;
  readonly timeoutMs: number;
}

interface OwnedDownloadResponse extends DownloadHttpResponse {
  cancel(): void;
}

async function* nativeResponseBody(
  response: IncomingMessage,
): AsyncIterable<Uint8Array> {
  try {
    for await (const chunk of response) {
      if (!(chunk instanceof Uint8Array)) throw new DownloadRequestError("transport");
      yield new Uint8Array(chunk);
    }
  } catch {
    // Native socket errors can also occur after headers and part of the body.
    throw new DownloadRequestError("transport");
  }
}

interface DownloadedCandidate {
  readonly bytes: Buffer;
  readonly candidate: MediaCandidate;
  readonly extension: string;
  readonly mime: string;
}

type ImageDimensions = DownloadImageDimensions;

export class VerifiedDownloadAdapter {
  readonly #artifactStore: ArtifactStore;
  readonly #context: DownloadExecutionContext;
  readonly #grantResolver: DownloadGrantResolver;
  readonly #http: DownloadHttpPort;
  readonly #imageDecoder: DownloadImageDecoderPort;
  readonly #policy: DownloadPolicyPort;
  readonly #probeAdapter: DownloadProbePort;
  readonly #resolver: DownloadDnsResolver;
  readonly #timer: DownloadTimer;
  readonly #utilityRoot: string;
  readonly #workspaceFactory: (
    utilityRoot: string,
    taskId: TaskId,
  ) => Promise<MediaWorkspace>;

  constructor(options: VerifiedDownloadAdapterOptions) {
    this.#artifactStore = options.artifactStore;
    this.#context = ownContext(options.context);
    this.#grantResolver = options.grantResolver;
    this.#http = options.http;
    this.#imageDecoder = options.imageDecoder;
    this.#policy = options.policy;
    this.#probeAdapter = options.probeAdapter;
    this.#resolver = options.resolver;
    this.#timer = options.timer;
    this.#utilityRoot = options.utilityRoot;
    this.#workspaceFactory =
      options.workspaceFactory ?? TaskMediaWorkspace.create;
  }

  async download(untrustedJob: MediaJob): Promise<ArtifactRef> {
    const context = this.#context;
    const scope = new DownloadOperationScope(context.signal);
    try {
      scope.startTimer(
        this.#timer,
        context.timeoutMs,
        context.correlationId,
      );
      try {
        await awaitInterruptible(
          loadDownloadLimits(),
          scope,
          context.correlationId,
        );
      } catch (error) {
        if (error instanceof DownloadExecutionError) {
          throw error;
        }
        throw inputError(context.correlationId);
      }
      const { mediaJobSchema } = await import("../contracts/media-job.js");
      const parsedJob = mediaJobSchema.safeParse(untrustedJob);
      if (
        !parsedJob.success ||
        parsedJob.data.kind !== "download" ||
        parsedJob.data.resource.task_id !== context.taskId ||
        parsedJob.data.output.task_id !== context.taskId
      ) {
        throw inputError(context.correlationId);
      }
      const job = parsedJob.data;
      scope.throwIfInterrupted(context.correlationId);

      const grantValue = await awaitInterruptible(
        this.#grantResolver.resolve(job.resource, scope.signal),
        scope,
        context.correlationId,
      );
      const grant = ownGrant(
        grantValue,
        job,
        context.correlationId,
        context.timeoutMs,
      );
      scope.throwIfInterrupted(context.correlationId);
      return await this.#materializeOwned(job.output, grant, scope);
    } catch (error) {
      throw normalizeDownloadError(error, context.correlationId, scope);
    } finally {
      scope.dispose();
    }
  }

  async materializeOutput(
    untrusted: ProviderOutputMaterializationRequest,
  ): Promise<ArtifactRef> {
    const context = this.#context;
    const scope = new DownloadOperationScope(context.signal);
    try {
      scope.startTimer(
        this.#timer,
        context.timeoutMs,
        context.correlationId,
      );
      try {
        await awaitInterruptible(
          loadDownloadLimits(),
          scope,
          context.correlationId,
        );
      } catch (error) {
        if (error instanceof DownloadExecutionError) throw error;
        throw inputError(context.correlationId);
      }
      if (
        untrusted === null ||
        typeof untrusted !== "object" ||
        Array.isArray(untrusted) ||
        !onlyKeys(untrusted, ["expectedMime", "mediaKind", "output", "source"])
      ) {
        throw inputError(context.correlationId);
      }
      let expectedMimeValue: unknown;
      let mediaKindValue: unknown;
      let outputValue: unknown;
      let sourceValue: unknown;
      try {
        ({
          expectedMime: expectedMimeValue,
          mediaKind: mediaKindValue,
          output: outputValue,
          source: sourceValue,
        } = untrusted as unknown as Record<string, unknown>);
      } catch {
        throw inputError(context.correlationId);
      }
      const { intendedArtifactSchema } = await import("../contracts/media-job.js");
      const output = intendedArtifactSchema.safeParse(outputValue);
      const expectedMimeText = typeof expectedMimeValue === "string"
        ? expectedMimeValue
        : undefined;
      const expectedMime = expectedMimeText === undefined
        ? undefined
        : parseMimeEssence(expectedMimeText);
      if (
        !output.success ||
        output.data.task_id !== context.taskId ||
        !isDownloadMediaKind(mediaKindValue) ||
        output.data.kind !== mediaKindValue ||
        typeof sourceValue !== "string" ||
        expectedMime === undefined ||
        expectedMimeText === undefined ||
        expectedMime !== expectedMimeText.toLowerCase() ||
        mediaKindForMime(expectedMime) !== mediaKindValue
      ) {
        throw inputError(context.correlationId);
      }
      const grant: OwnedRetrievalGrant = Object.freeze({
        expectedMime,
        maxBytes: currentDownloadLimits().bytes,
        mediaKind: mediaKindValue,
        requestHeaders: Object.freeze({}),
        source: sourceValue,
        timeoutMs: context.timeoutMs,
      });
      scope.throwIfInterrupted(context.correlationId);
      return await this.#materializeOwned(output.data, grant, scope);
    } catch (error) {
      throw normalizeDownloadError(error, context.correlationId, scope);
    } finally {
      scope.dispose();
    }
  }

  async retrieveOutput(
    untrusted: ProviderOutputRetrievalRequest,
  ): Promise<RetrievedProviderOutput> {
    const context = this.#context;
    const scope = new DownloadOperationScope(context.signal);
    try {
      scope.startTimer(
        this.#timer,
        context.timeoutMs,
        context.correlationId,
      );
      try {
        await awaitInterruptible(
          loadDownloadLimits(),
          scope,
          context.correlationId,
        );
      } catch (error) {
        if (error instanceof DownloadExecutionError) throw error;
        throw inputError(context.correlationId);
      }
      if (
        untrusted === null ||
        typeof untrusted !== "object" ||
        Array.isArray(untrusted) ||
        !onlyKeys(untrusted, ["mediaKind", "source"])
      ) {
        throw inputError(context.correlationId);
      }
      let mediaKind: unknown;
      let source: unknown;
      try {
        ({ mediaKind, source } = untrusted as unknown as Record<string, unknown>);
      } catch {
        throw inputError(context.correlationId);
      }
      if (
        !isDownloadMediaKind(mediaKind) ||
        typeof source !== "string"
      ) {
        throw inputError(context.correlationId);
      }
      const grant: OwnedRetrievalGrant = Object.freeze({
        expectedMime: null,
        maxBytes: mediaKind === "audio"
          ? MAX_SPEECH_AUDIO_BYTES
          : mediaKind === "image"
          ? MAX_DIRECT_MEDIA_IMAGE_BYTES
          : MAX_DIRECT_MEDIA_VIDEO_BYTES,
        mediaKind,
        requestHeaders: Object.freeze({}),
        source,
        timeoutMs: context.timeoutMs,
      });
      scope.throwIfInterrupted(context.correlationId);
      return await this.#retrieveOwnedOutput(grant, scope);
    } catch (error) {
      throw normalizeDownloadError(error, context.correlationId, scope);
    } finally {
      scope.dispose();
    }
  }

  async #retrieveOwnedOutput(
    grant: OwnedRetrievalGrant,
    scope: DownloadOperationScope,
  ): Promise<RetrievedProviderOutput> {
    const context = this.#context;
    let candidate: DownloadedCandidate | undefined;
    let workspace: MediaWorkspace | undefined;
    try {
      let canonical;
      try {
        canonical = this.#policy.canonicalize(grant.source);
      } catch {
        throw policyError(context.correlationId);
      }
      const initialAddresses = await this.#resolveAddresses(
        canonical.hostname,
        scope,
        context.correlationId,
      );
      let target: ReviewedDownloadTarget;
      try {
        target = this.#policy.reviewCanonical(canonical, initialAddresses);
      } catch {
        throw policyError(context.correlationId);
      }
      const initialTarget = target;
      workspace = await awaitInterruptible(
        this.#workspaceFactory(this.#utilityRoot, context.taskId),
        scope,
        context.correlationId,
        async (lateWorkspace) => {
          await lateWorkspace.cleanup().catch(() => undefined);
        },
      );
      await validateWorkspace(workspace, this.#utilityRoot);
      scope.throwIfInterrupted(context.correlationId);
      candidate = await this.#retrieve(
        target,
        initialTarget,
        grant,
        workspace,
        scope,
        context.correlationId,
      );
      scope.throwIfInterrupted(context.correlationId);
      await workspace.cleanup();
      workspace = undefined;
      scope.throwIfInterrupted(context.correlationId);
      const bytes = new Uint8Array(candidate.bytes);
      candidate.bytes.fill(0);
      return Object.freeze({
        bytes,
        mimeType: candidate.mime as RetrievedProviderOutput["mimeType"],
      });
    } catch (error) {
      if (candidate !== undefined) candidate.bytes.fill(0);
      await workspace?.cleanup().catch(() => undefined);
      // A direct visual result has not been published. Its caller may retry just
      // the transfer, with the same URL, address, redirect and integrity checks.
      if (grant.mediaKind !== "audio" && error instanceof DownloadRequestError && error.kind === "transport") {
        throw new DownloadExecutionError(downloadDiagnostic(
          context.correlationId, "DOWNLOAD_UNAVAILABLE", "Result transfer unavailable",
        ));
      }
      throw error;
    }
  }

  async #materializeOwned(
    output: IntendedArtifact,
    grant: OwnedRetrievalGrant,
    scope: DownloadOperationScope,
  ): Promise<ArtifactRef> {
    const context = this.#context;
    let workspace: MediaWorkspace | undefined;
    try {
      let canonical;
      try {
        canonical = this.#policy.canonicalize(grant.source);
      } catch {
        throw policyError(context.correlationId);
      }
      const initialAddresses = await this.#resolveAddresses(
        canonical.hostname,
        scope,
        context.correlationId,
      );
      let target: ReviewedDownloadTarget;
      try {
        target = this.#policy.reviewCanonical(canonical, initialAddresses);
      } catch {
        throw policyError(context.correlationId);
      }
      const initialTarget = target;

      workspace = await awaitInterruptible(
        this.#workspaceFactory(this.#utilityRoot, context.taskId),
        scope,
        context.correlationId,
        async (lateWorkspace) => {
          await lateWorkspace.cleanup().catch(() => undefined);
        },
      );
      await validateWorkspace(workspace, this.#utilityRoot);
      scope.throwIfInterrupted(context.correlationId);

      const candidate = await this.#retrieve(
        target,
        initialTarget,
        grant,
        workspace,
        scope,
        context.correlationId,
      );
      await this.#verifyMedia(
        candidate,
        grant,
        output.kind,
        workspace,
        scope,
        context.correlationId,
      );
      const expectedDigest = grant.expectedDigest ?? sha256(candidate.bytes);
      await verifyCandidateUnchanged(
        candidate,
        expectedDigest,
        scope,
        context.correlationId,
      );
      scope.throwIfInterrupted(context.correlationId);

      const {
        artifactRecordSchema,
        artifactRefSchema,
        relativeArtifactPathSchema,
      } = await import("@onepix/domain");
      const artifactPath = relativeArtifactPathSchema.parse(
        `media/${output.id}.${candidate.extension}`,
      );
      scope.beginCommit(context.correlationId);
      let recordValue;
      try {
        recordValue = await this.#artifactStore.put({
          bytes: candidate.bytes,
          kind: output.kind,
          path: artifactPath,
          task_id: output.task_id,
        });
      } catch {
        throw inputError(context.correlationId);
      }
      const record = artifactRecordSchema.safeParse(recordValue);
      if (
        !record.success ||
        record.data.kind !== output.kind ||
        record.data.path !== artifactPath ||
        record.data.sha256 !== expectedDigest ||
        record.data.size !== candidate.bytes.byteLength ||
        record.data.task_id !== output.task_id
      ) {
        throw inputError(context.correlationId);
      }
      const artifact = artifactRefSchema.safeParse({
        ...output,
        digest: record.data.sha256,
      });
      if (!artifact.success) throw inputError(context.correlationId);
      await workspace.cleanup().catch(() => undefined);
      return Object.freeze(artifact.data);
    } catch (error) {
      const ownedError = normalizeDownloadError(
        error,
        context.correlationId,
        scope,
      );
      if (workspace !== undefined) {
        if (ownedError.preserveWorkspace) {
          await workspace.preserveForDeferredRecovery().catch(() => undefined);
        } else {
          await workspace.cleanup().catch(() => undefined);
        }
      }
      throw ownedError;
    }
  }

  async #resolveAddresses(
    hostname: string,
    scope: DownloadOperationScope,
    correlationId: string,
  ): Promise<readonly string[]> {
    let value: readonly string[];
    try {
      value = await awaitInterruptible(
        this.#resolver.resolve(hostname, scope.signal),
        scope,
        correlationId,
      );
    } catch (error) {
      if (error instanceof DownloadExecutionError) {
        throw error;
      }
      throw policyError(correlationId);
    }
    if (
      !Array.isArray(value) ||
      value.some((address) => typeof address !== "string")
    ) {
      throw policyError(correlationId);
    }
    return Object.freeze([...value]);
  }

  async #retrieve(
    initialTarget: ReviewedDownloadTarget,
    pinnedTarget: ReviewedDownloadTarget,
    grant: OwnedRetrievalGrant,
    workspace: MediaWorkspace,
    scope: DownloadOperationScope,
    correlationId: string,
  ): Promise<DownloadedCandidate> {
    const route = {target: initialTarget, redirects: 0};
    const request = (range?: VideoRange) =>
      this.#requestResponse(route, pinnedTarget, grant, scope, correlationId, range);
    const response = await request();
    try {
      return await consumeResponse(response, grant, workspace, scope, correlationId, request);
    } catch (error) {
      response.cancel();
      throw error;
    }
  }

  async #requestResponse(
    route: {target: ReviewedDownloadTarget; redirects: number},
    pinnedTarget: ReviewedDownloadTarget,
    grant: OwnedRetrievalGrant,
    scope: DownloadOperationScope,
    correlationId: string,
    range?: VideoRange,
  ): Promise<OwnedDownloadResponse> {
    for (;;) {
      scope.throwIfInterrupted(correlationId);
      const {target} = route;
      let rawResponse: DownloadHttpResponse;
      try {
        rawResponse = await awaitInterruptible(
          this.#http.request(downloadRequest(target, grant, scope.signal, range)),
          scope,
          correlationId,
          (lateResponse) => {
            safeCancel(lateResponse);
          },
        );
      } catch (error) {
        if (error instanceof DownloadRequestError || error instanceof DownloadExecutionError) {
          throw error;
        }
        throw policyError(correlationId);
      }

      let response: OwnedDownloadResponse;
      try {
        response = ownResponse(rawResponse);
      } catch {
        safeCancel(rawResponse);
        throw inputError(correlationId);
      }
      if (!connectedToReviewedTarget(response, target, this.#policy)) {
        response.cancel();
        throw policyError(correlationId);
      }

      if (redirectStatuses.has(response.status)) {
        if (route.redirects >= currentDownloadLimits().redirects) {
          response.cancel();
          throw policyError(correlationId);
        }
        const location = exactlyOneHeader(response.rawHeaders, "location");
        if (location === undefined) {
          response.cancel();
          throw policyError(correlationId);
        }
        let redirectCanonical;
        try {
          redirectCanonical = this.#policy.canonicalizeRedirect(
            pinnedTarget,
            target,
            location,
          );
        } catch {
          response.cancel();
          throw policyError(correlationId);
        }
        response.cancel();
        const addresses = await this.#resolveAddresses(
          redirectCanonical.hostname,
          scope,
          correlationId,
        );
        try {
          route.target = this.#policy.reviewRedirect(
            pinnedTarget,
            redirectCanonical.normalizedUrl,
            addresses,
          );
        } catch {
          throw policyError(correlationId);
        }
        route.redirects += 1;
        // An ETag identifies one representation of one URL. On a new URL
        // request the full representation and never forward its predecessor's tag.
        range = undefined;
        continue;
      }

      if (response.status < 200 || response.status > 299) {
        response.cancel();
        if ([408, 500, 502, 503, 504].includes(response.status)) throw new DownloadRequestError("transport");
        throw policyError(correlationId);
      }
      if (grant.mediaKind === "video" && (
        response.status === 206
          ? range === undefined
          : response.status !== 200 || headersFor(response.rawHeaders, "content-range").length !== 0
      )) {
        response.cancel();
        throw integrityError(correlationId);
      }
      return response;
    }
  }

  async #verifyMedia(
    candidate: DownloadedCandidate,
    grant: OwnedRetrievalGrant,
    outputKind: DownloadMediaKind,
    workspace: MediaWorkspace,
    scope: DownloadOperationScope,
    correlationId: string,
  ): Promise<void> {
    if (grant.mediaKind !== outputKind) {
      throw inputError(correlationId);
    }
    if (grant.mediaKind === "image") {
      const dimensions = validateImage(
        candidate.bytes,
        candidate.mime,
        correlationId,
      );
      if (candidate.mime !== "image/png") {
        if (
          candidate.mime !== "image/jpeg" &&
          candidate.mime !== "image/webp"
        ) {
          throw inputError(correlationId);
        }
        let decodedValue: DownloadImageDimensions;
        try {
          decodedValue = await awaitInterruptible(
            this.#imageDecoder.decodeComplete(candidate.candidate.path, {
              candidatePath: candidate.candidate.path,
              candidateRoot: candidate.candidate.root,
              correlationId,
              cwd: workspace.work,
              expectedHeight: dimensions.height,
              expectedWidth: dimensions.width,
              mime: candidate.mime,
              signal: scope.signal,
            }),
            scope,
            correlationId,
          );
        } catch (error) {
          if (error instanceof DownloadExecutionError) {
            throw error;
          }
          const diagnostic = diagnosticOf(error);
          if (diagnostic?.code === "MEDIA_TIMEOUT") {
            throw timeoutError(correlationId);
          }
          if (diagnostic?.code === "MEDIA_CANCELLED") {
            throw cancelledError(correlationId);
          }
          throw inputError(correlationId);
        }
        const decoded = ownImageDimensions(decodedValue, correlationId);
        if (
          decoded.width !== dimensions.width ||
          decoded.height !== dimensions.height
        ) {
          throw inputError(correlationId);
        }
      }
      return;
    }

    const probeCandidate = await workspace.createCandidate("probe");
    await validateCandidate(probeCandidate, workspace, "probe");
    let probeValue: NormalizedProbe;
    try {
      probeValue = await awaitInterruptible(
        this.#probeAdapter.probe(candidate.candidate.path, {
          candidatePath: probeCandidate.path,
          candidateRoot: probeCandidate.root,
          correlationId,
          cwd: workspace.work,
          signal: scope.signal,
        }),
        scope,
        correlationId,
      );
    } catch (error) {
      const diagnostic = diagnosticOf(error);
      if (diagnostic?.detail === terminationFailedDetail) {
        throw inputError(correlationId, true);
      }
      if (diagnostic?.code === "MEDIA_TIMEOUT") {
        throw timeoutError(correlationId);
      }
      if (diagnostic?.code === "MEDIA_CANCELLED") {
        throw cancelledError(correlationId);
      }
      if (error instanceof DownloadExecutionError) {
        throw error;
      }
      throw inputError(correlationId);
    }
    scope.throwIfInterrupted(correlationId);
    const { normalizedProbeSchema } = await import("../contracts/probe.js");
    const probe = normalizedProbeSchema.safeParse(probeValue);
    if (!probe.success || !probeMatchesRole(probe.data, grant.mediaKind, candidate.mime)) {
      throw inputError(correlationId);
    }
  }
}

class DownloadOperationScope {
  readonly #controller = new AbortController();
  readonly #externalSignal: AbortSignal;
  readonly #onExternalAbort: () => void;
  #committing = false;
  #disposed = false;
  #interruption: DownloadInterruptionKind | undefined;
  #timer: DownloadTimerHandle | undefined;

  constructor(externalSignal: AbortSignal) {
    this.#externalSignal = externalSignal;
    this.#onExternalAbort = () => {
      this.#interrupt("cancelled");
    };
    if (externalSignal.aborted) {
      this.#interrupt("cancelled");
    } else {
      externalSignal.addEventListener("abort", this.#onExternalAbort, {
        once: true,
      });
    }
  }

  get signal(): AbortSignal {
    return this.#controller.signal;
  }

  startTimer(
    timer: DownloadTimer,
    timeoutMs: number,
    correlationId: string,
  ): void {
    try {
      this.#timer = timer.start(timeoutMs, () => {
        this.#interrupt("timeout");
      });
    } catch {
      throw inputError(correlationId);
    }
  }

  beginCommit(correlationId: string): void {
    this.throwIfInterrupted(correlationId);
    this.#committing = true;
    this.dispose();
  }

  throwIfInterrupted(correlationId: string): void {
    if (this.#interruption === "timeout") {
      throw timeoutError(correlationId);
    }
    if (this.#interruption === "cancelled") {
      throw cancelledError(correlationId);
    }
  }

  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.#externalSignal.removeEventListener("abort", this.#onExternalAbort);
    try {
      this.#timer?.dispose();
    } catch {
      // Disposal must not replace an operation result.
    }
  }

  #interrupt(kind: DownloadInterruptionKind): void {
    if (this.#committing || this.#interruption !== undefined) {
      return;
    }
    this.#interruption = kind;
    this.#controller.abort();
  }
}

async function awaitInterruptible<T>(
  promise: Promise<T>,
  scope: DownloadOperationScope,
  correlationId: string,
  onLateValue?: (value: T) => void | Promise<void>,
): Promise<T> {
  scope.throwIfInterrupted(correlationId);
  return new Promise<T>((resolvePromise, rejectPromise) => {
    let settled = false;
    const signal = scope.signal;
    const onAbort = () => {
      if (settled) {
        return;
      }
      settled = true;
      rejectPromise(interruptedError(scope, correlationId));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void Promise.resolve(promise).then(
      (value) => {
        if (settled) {
          if (onLateValue !== undefined) {
            void Promise.resolve(onLateValue(value)).catch(() => undefined);
          }
          return;
        }
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolvePromise(value);
      },
      (error: unknown) => {
        if (settled) {
          return;
        }
        settled = true;
        signal.removeEventListener("abort", onAbort);
        rejectPromise(error);
      },
    );
  });
}

function interruptedError(
  scope: DownloadOperationScope,
  correlationId: string,
): DownloadExecutionError {
  try {
    scope.throwIfInterrupted(correlationId);
  } catch (error) {
    return error as DownloadExecutionError;
  }
  return cancelledError(correlationId);
}

function loadDownloadLimits(): Promise<OwnedDownloadLimits> {
  downloadLimitsPromise ??= import("../contracts/policy.js").then(
    ({ mediaLimits }) => {
      if (
        !Number.isSafeInteger(mediaLimits.downloadBytes) ||
        mediaLimits.downloadBytes <= 0 ||
        !Number.isSafeInteger(mediaLimits.downloadRedirects) ||
        mediaLimits.downloadRedirects < 0 ||
        !Number.isSafeInteger(mediaLimits.maxCanvasPixels) ||
        mediaLimits.maxCanvasPixels <= 0
      ) {
        throw new TypeError("Invalid download limits");
      }
      const limits = Object.freeze({
        bytes: mediaLimits.downloadBytes,
        canvasPixels: mediaLimits.maxCanvasPixels,
        redirects: mediaLimits.downloadRedirects,
      });
      downloadLimits = limits;
      return limits;
    },
  );
  return downloadLimitsPromise;
}

function currentDownloadLimits(): OwnedDownloadLimits {
  if (downloadLimits === undefined) {
    throw new TypeError("Download limits are unavailable");
  }
  return downloadLimits;
}

function ownContext(context: DownloadExecutionContext): DownloadExecutionContext {
  let correlationId: unknown;
  let signal: unknown;
  let taskId: unknown;
  let timeoutMs: unknown;
  try {
    ({ correlationId, signal, taskId, timeoutMs } =
      context as unknown as Record<string, unknown>);
  } catch {
    throw inputError("correlation_00000000000000000000000000");
  }
  if (
    context === null ||
    typeof context !== "object" ||
    typeof correlationId !== "string" ||
    !correlationIdPattern.test(correlationId) ||
    !(signal instanceof AbortSignal) ||
    typeof taskId !== "string" ||
    !taskIdPattern.test(taskId) ||
    !Number.isSafeInteger(timeoutMs) ||
    (timeoutMs as number) <= 0 ||
    (timeoutMs as number) > downloadTimeoutCeilingMs
  ) {
    throw inputError("correlation_00000000000000000000000000");
  }
  return Object.freeze({
    correlationId,
    signal,
    taskId: taskId as TaskId,
    timeoutMs: timeoutMs as number,
  });
}

function ownGrant(
  value: DownloadGrant | undefined,
  job: Extract<MediaJob, { readonly kind: "download" }>,
  correlationId: string,
  operationTimeoutMs: number,
): OwnedDownloadGrant {
  if (
    value === undefined ||
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    throw inputError(correlationId);
  }
  const allowedKeys = [
      "expectedMime",
      "maxBytes",
      "mediaKind",
      "requestHeaders",
      "resource",
      "source",
      "timeoutMs",
    ] as const;
  const requiredKeys = allowedKeys.filter((key) => key !== "requestHeaders");
  let expectedMimeValue: unknown;
  let maxBytesValue: unknown;
  let mediaKindValue: unknown;
  let requestHeadersValue: unknown;
  let resourceValue: unknown;
  let sourceValue: unknown;
  let timeoutMsValue: unknown;
  try {
    if (
      !onlyKeys(value, allowedKeys) ||
      requiredKeys.some((key) => !Object.hasOwn(value, key))
    ) {
      throw new TypeError("Invalid download grant");
    }
    ({
      expectedMime: expectedMimeValue,
      maxBytes: maxBytesValue,
      mediaKind: mediaKindValue,
      requestHeaders: requestHeadersValue,
      resource: resourceValue,
      source: sourceValue,
      timeoutMs: timeoutMsValue,
    } = value as unknown as Record<string, unknown>);
  } catch {
    throw inputError(correlationId);
  }
  if (
    typeof expectedMimeValue !== "string" ||
    typeof sourceValue !== "string" ||
    !Number.isSafeInteger(maxBytesValue) ||
    (maxBytesValue as number) <= 0 ||
    !Number.isSafeInteger(timeoutMsValue) ||
    (timeoutMsValue as number) <= 0 ||
    (timeoutMsValue as number) > downloadTimeoutCeilingMs ||
    timeoutMsValue !== operationTimeoutMs ||
    !isDownloadMediaKind(mediaKindValue)
  ) {
    if (
      typeof maxBytesValue === "number" &&
      maxBytesValue > currentDownloadLimits().bytes
    ) {
      throw policyError(correlationId);
    }
    throw inputError(correlationId);
  }
  const maxBytes = maxBytesValue as number;
  if (maxBytes > currentDownloadLimits().bytes) {
    throw policyError(correlationId);
  }
  const resource = ownGrantResource(resourceValue, correlationId);
  if (
    resource.id !== job.resource.id ||
    resource.digest !== job.resource.digest ||
    resource.task_id !== job.resource.task_id ||
    resource.schema_version !== job.resource.schema_version ||
    mediaKindValue !== job.output.kind
  ) {
    throw inputError(correlationId);
  }
  const expectedMime = parseMimeEssence(expectedMimeValue);
  const requestHeaders = ownRequestHeaders(
    requestHeadersValue as Readonly<Record<string, string>> | undefined,
    correlationId,
  );
  if (
    expectedMime === undefined ||
    expectedMime !== expectedMimeValue.toLowerCase() ||
    mediaKindForMime(expectedMime) !== mediaKindValue ||
    (mediaKindValue === "video" && ("range" in requestHeaders || "if-range" in requestHeaders))
  ) {
    throw inputError(correlationId);
  }
  return Object.freeze({
    expectedDigest: resource.digest,
    expectedMime,
    maxBytes,
    mediaKind: mediaKindValue,
    requestHeaders,
    resource: Object.freeze({ ...job.resource }),
    source: sourceValue,
    timeoutMs: timeoutMsValue as number,
  });
}

function ownGrantResource(
  value: unknown,
  correlationId: string,
): ResourceRef {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !onlyKeys(value, ["digest", "id", "schema_version", "task_id"])
  ) {
    throw inputError(correlationId);
  }
  let digest: unknown;
  let id: unknown;
  let schemaVersion: unknown;
  let taskId: unknown;
  try {
    ({
      digest,
      id,
      schema_version: schemaVersion,
      task_id: taskId,
    } = value as Record<string, unknown>);
  } catch {
    throw inputError(correlationId);
  }
  if (
    typeof digest !== "string" ||
    !/^[a-f0-9]{64}$/u.test(digest) ||
    typeof id !== "string" ||
    typeof taskId !== "string" ||
    schemaVersion !== 1
  ) {
    throw inputError(correlationId);
  }
  return Object.freeze({
    digest,
    id,
    schema_version: 1,
    task_id: taskId,
  }) as ResourceRef;
}

function ownRequestHeaders(
  value: Readonly<Record<string, string>> | undefined,
  correlationId: string,
): Readonly<Record<string, string>> {
  if (value === undefined) {
    return Object.freeze({});
  }
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null) ||
    Object.getOwnPropertySymbols(value).length !== 0 ||
    Object.keys(value).length > 32
  ) {
    throw inputError(correlationId);
  }
  const forbidden = new Set([
    "accept-encoding",
    "connection",
    "content-encoding",
    "content-length",
    "host",
    "proxy-connection",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
  ]);
  const headers = Object.create(null) as Record<string, string>;
  let totalLength = 0;
  for (const [rawName, rawValue] of Object.entries(value)) {
    const name = rawName.toLowerCase();
    if (
      !headerNamePattern.test(rawName) ||
      typeof rawValue !== "string" ||
      /[\u0000-\u0008\u000a-\u001f\u007f]/u.test(rawValue) ||
      forbidden.has(name) ||
      Object.hasOwn(headers, name)
    ) {
      throw inputError(correlationId);
    }
    totalLength += name.length + rawValue.length;
    if (totalLength > 16 * 1024) {
      throw inputError(correlationId);
    }
    headers[name] = rawValue;
  }
  return Object.freeze(headers);
}

function downloadRequest(
  target: ReviewedDownloadTarget,
  grant: OwnedRetrievalGrant,
  signal: AbortSignal,
  range?: VideoRange,
): DownloadRequest {
  const headers = Object.freeze({
    ...grant.requestHeaders,
    "accept-encoding": "identity",
    ...(range ? {range: `bytes=${range.offset}-`, "if-range": range.etag} : {}),
  });
  return Object.freeze({
    addresses: Object.freeze([...target.addresses]),
    automaticRedirects: false as const,
    headers,
    hostHeader: target.hostHeader,
    hostname: target.hostname,
    method: "GET" as const,
    port: target.port,
    protocol: target.protocol,
    proxy: false as const,
    requestTarget: target.requestTarget,
    ...(target.serverName === undefined
      ? {}
      : { serverName: target.serverName }),
    signal,
    timeoutMs: grant.timeoutMs,
  });
}

function ownResponse(value: DownloadHttpResponse): OwnedDownloadResponse {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    throw new TypeError("Invalid download response");
  }
  let bodyValue: unknown;
  let cancelValue: unknown;
  let connectedAddressValue: unknown;
  let connectedFamilyValue: unknown;
  let rawHeadersValue: unknown;
  let statusValue: unknown;
  try {
    ({
      body: bodyValue,
      cancel: cancelValue,
      connectedAddress: connectedAddressValue,
      connectedFamily: connectedFamilyValue,
      rawHeaders: rawHeadersValue,
      status: statusValue,
    } = value as unknown as Record<string, unknown>);
  } catch {
    throw new TypeError("Invalid download response");
  }
  if (
    typeof cancelValue !== "function" ||
    typeof connectedAddressValue !== "string" ||
    (connectedFamilyValue !== "IPv4" && connectedFamilyValue !== "IPv6") ||
    !Number.isInteger(statusValue) ||
    (statusValue as number) < 100 ||
    (statusValue as number) > 599 ||
    !isAsyncIterable(bodyValue) ||
    !Array.isArray(rawHeadersValue)
  ) {
    throw new TypeError("Invalid download response");
  }
  const rawHeaders: Array<readonly [string, string]> = [];
  let headerBytes = 0;
  for (const header of rawHeadersValue) {
    if (
      !Array.isArray(header) ||
      header.length !== 2 ||
      typeof header[0] !== "string" ||
      typeof header[1] !== "string" ||
      !headerNamePattern.test(header[0]) ||
      /[\u0000-\u0008\u000a-\u001f\u007f]/u.test(header[1])
    ) {
      throw new TypeError("Invalid download response");
    }
    headerBytes += header[0].length + header[1].length;
    if (rawHeaders.length >= 128 || headerBytes > 64 * 1024) {
      throw new TypeError("Invalid download response");
    }
    rawHeaders.push(Object.freeze([header[0].toLowerCase(), header[1]]));
  }
  let cancelled = false;
  return Object.freeze({
    body: bodyValue,
    cancel() {
      if (cancelled) {
        return;
      }
      cancelled = true;
      try {
        cancelValue.call(value);
      } catch {
        // Cancellation is best effort and never changes the stable diagnostic.
      }
    },
    connectedAddress: connectedAddressValue,
    connectedFamily: connectedFamilyValue,
    rawHeaders: Object.freeze(rawHeaders),
    status: statusValue as number,
  });
}

function connectedToReviewedTarget(
  response: OwnedDownloadResponse,
  target: ReviewedDownloadTarget,
  policy: DownloadPolicyPort,
): boolean {
  const family = isIP(response.connectedAddress);
  return (
    ((response.connectedFamily === "IPv4" && family === 4) ||
      (response.connectedFamily === "IPv6" && family === 6)) &&
    policy.acceptsConnectedAddress(target, response.connectedAddress)
  );
}

function strongVideoETag(response: OwnedDownloadResponse): string | undefined {
  const tag = exactlyOneHeader(response.rawHeaders, "etag");
  // Accept a single strong, quoted, printable ASCII opaque tag only.
  return tag !== undefined && /^"[\x21\x23-\x7e]{1,512}"$/u.test(tag) ? tag : undefined;
}

interface DownloadProgress {
  readonly hash: ReturnType<typeof createHash>;
  readonly total: number | undefined;
  observed: number;
}

async function appendResponseBody(
  response: OwnedDownloadResponse,
  grant: OwnedRetrievalGrant,
  handle: FileHandle,
  progress: DownloadProgress,
  scope: DownloadOperationScope,
  correlationId: string,
): Promise<void> {
  const iterator = response.body[Symbol.asyncIterator]();
  try {
    for (;;) {
      scope.throwIfInterrupted(correlationId);
      const step = await awaitInterruptible(
        Promise.resolve(iterator.next()),
        scope,
        correlationId,
      );
      if (
        step === null ||
        typeof step !== "object" ||
        typeof step.done !== "boolean"
      ) {
        throw inputError(correlationId);
      }
      if (step.done) {
        break;
      }
      scope.throwIfInterrupted(correlationId);
      if (!(step.value instanceof Uint8Array)) {
        throw inputError(correlationId);
      }
      const chunk = new Uint8Array(step.value);
      const {observed, total} = progress;
      if (
        chunk.byteLength > grant.maxBytes - observed ||
        !Number.isSafeInteger(observed + chunk.byteLength)
      ) {
        throw policyError(correlationId);
      }
      if (grant.mediaKind === "video" && total !== undefined && chunk.byteLength > total - observed) {
        throw integrityError(correlationId);
      }
      await writeAll(handle, chunk, observed);
      progress.hash.update(chunk);
      progress.observed += chunk.byteLength;
    }
  } catch (error) {
    closeIterator(iterator);
    throw error;
  }
}

async function consumeResponse(
  response: OwnedDownloadResponse,
  grant: OwnedRetrievalGrant,
  workspace: MediaWorkspace,
  scope: DownloadOperationScope,
  correlationId: string,
  requestRange: (range: VideoRange) => Promise<OwnedDownloadResponse>,
): Promise<DownloadedCandidate> {
  const framing = parseResponseHeaders(response.rawHeaders, grant, correlationId);
  if (framing.contentLength !== undefined && framing.contentLength > grant.maxBytes) {
    throw policyError(correlationId);
  }
  const extension = extensionForMime(framing.mime);
  const candidate = await workspace.createCandidate(extension);
  await validateCandidate(candidate, workspace, extension);

  let handle: FileHandle | undefined;
  let progress: DownloadProgress = {hash: createHash("sha256"), observed: 0, total: framing.contentLength};
  try {
    handle = await openExclusive(candidate.path);
    for (let attempt = 0; ; attempt += 1) {
      const {observed: start, total} = progress;
      try {
        await appendResponseBody(response, grant, handle, progress, scope, correlationId);
        if (total === undefined || total === progress.observed) break;
        if (grant.mediaKind !== "video") throw inputError(correlationId);
        if (response.status === 206) throw integrityError(correlationId);
        // Some transports signal a truncated full body with an early EOF.
      } catch (error) {
        if (grant.mediaKind !== "video" || !(error instanceof DownloadRequestError) || error.kind !== "transport") {
          throw error;
        }
      }
      response.cancel();
      scope.throwIfInterrupted(correlationId);
      const etag = strongVideoETag(response);
      const offset = progress.observed;
      if (attempt >= maxVideoResumptions || !etag || total === undefined || offset <= start || offset >= total) {
        throw new DownloadRequestError("transport");
      }
      response = await requestRange({offset, etag});
      const next = parseResponseHeaders(response.rawHeaders, grant, correlationId);
      if (next.contentLength !== undefined && next.contentLength > grant.maxBytes) throw policyError(correlationId);
      if (next.mime !== framing.mime) throw integrityError(correlationId);
      if (response.status === 206) {
        const range = exactlyOneHeader(response.rawHeaders, "content-range");
        if (strongVideoETag(response) !== etag || next.contentLength !== total - offset ||
            range?.toLowerCase() !== `bytes ${offset}-${total - 1}/${total}`) {
          throw integrityError(correlationId);
        }
      } else {
        // A full 200 can represent a changed object or a server ignoring Range.
        // Reset both file and digest before writing any bytes of the new body.
        await handle.truncate(0);
        progress = {hash: createHash("sha256"), observed: 0, total: next.contentLength};
      }
    }
    const {hash, observed} = progress;
    await handle.sync();
    await handle.close();
    handle = undefined;

    const digest = hash.digest("hex");
    if (grant.expectedDigest !== undefined && digest !== grant.expectedDigest) {
      throw integrityError(correlationId);
    }
    const persisted = await readCandidateExactly(
      candidate.path,
      observed,
      grant.maxBytes,
    );
    if (
      persisted.byteLength !== observed ||
      sha256(persisted) !== digest
    ) {
      persisted.fill(0);
      throw integrityError(correlationId);
    }
    return Object.freeze({
      bytes: persisted,
      candidate,
      extension,
      mime: framing.mime,
    });
  } catch (error) {
    response.cancel();
    throw error;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function parseResponseHeaders(
  headers: readonly (readonly [string, string])[],
  grant: OwnedRetrievalGrant,
  correlationId: string,
): {
  readonly contentLength?: number;
  readonly mime: string;
} {
  const lengths = headersFor(headers, "content-length");
  const transferEncodings = headersFor(headers, "transfer-encoding");
  const contentEncodings = headersFor(headers, "content-encoding");
  const contentTypes = headersFor(headers, "content-type");
  if (
    lengths.length > 1 ||
    transferEncodings.length > 1 ||
    contentEncodings.length > 1 ||
    contentTypes.length !== 1 ||
    (lengths.length === 1 && transferEncodings.length === 1)
  ) {
    throw inputError(correlationId);
  }
  if (
    transferEncodings.length === 1 &&
    transferEncodings[0]!.trim().toLowerCase() !== "chunked"
  ) {
    throw inputError(correlationId);
  }
  if (
    contentEncodings.length === 1 &&
    contentEncodings[0]!.trim().toLowerCase() !== "identity"
  ) {
    throw inputError(correlationId);
  }

  let contentLength: number | undefined;
  if (lengths.length === 1) {
    const rawLength = lengths[0]!;
    if (!/^(?:0|[1-9][0-9]*)$/u.test(rawLength)) {
      throw inputError(correlationId);
    }
    contentLength = Number(rawLength);
    if (!Number.isSafeInteger(contentLength)) {
      throw inputError(correlationId);
    }
  }
  const mime = parseMimeEssence(contentTypes[0]!);
  if (
    mime === undefined ||
    (grant.expectedMime === null
      ? directOutputKindForMime(mime) !== grant.mediaKind
      : mime !== grant.expectedMime)
  ) {
    throw inputError(correlationId);
  }
  return Object.freeze({
    ...(contentLength === undefined ? {} : { contentLength }),
    mime,
  });
}

function exactlyOneHeader(
  headers: readonly (readonly [string, string])[],
  name: string,
): string | undefined {
  const values = headersFor(headers, name);
  return values.length === 1 ? values[0] : undefined;
}

function headersFor(
  headers: readonly (readonly [string, string])[],
  name: string,
): readonly string[] {
  return headers
    .filter(([headerName]) => headerName === name)
    .map(([, value]) => value);
}

async function validateWorkspace(
  workspace: MediaWorkspace,
  utilityRoot: string,
): Promise<void> {
  if (
    !isTaskMediaWorkspace(workspace) ||
    typeof workspace.cleanup !== "function" ||
    typeof workspace.createCandidate !== "function" ||
    typeof workspace.preserveForDeferredRecovery !== "function" ||
    !isAbsolute(workspace.root) ||
    !isAbsolute(workspace.work)
  ) {
    throw new TypeError("Invalid media workspace");
  }
  const [ownedUtilityRoot, ownedRoot, ownedWork, rootMetadata] =
    await Promise.all([
      realpath(utilityRoot),
      realpath(workspace.root),
      realpath(workspace.work),
      lstat(workspace.root),
    ]);
  if (
    dirname(ownedRoot) !== ownedUtilityRoot ||
    dirname(ownedWork) !== ownedRoot ||
    basename(ownedWork) !== "work" ||
    !rootMetadata.isDirectory() ||
    rootMetadata.isSymbolicLink() ||
    (process.platform !== "win32" &&
      ((rootMetadata.mode & 0o777) !== 0o700 ||
        typeof process.getuid !== "function" ||
        rootMetadata.uid !== process.getuid()))
  ) {
    throw new TypeError("Invalid media workspace");
  }
}

async function validateCandidate(
  candidate: MediaCandidate,
  workspace: MediaWorkspace,
  extension: string,
): Promise<void> {
  if (
    !isTaskMediaCandidate(candidate) ||
    !isAbsolute(candidate.root) ||
    !isAbsolute(candidate.path) ||
    resolve(dirname(candidate.path)) !== resolve(candidate.root) ||
    basename(candidate.path) !== `output.${extension}`
  ) {
    throw new TypeError("Invalid media candidate");
  }
  const [ownedWorkspaceRoot, ownedCandidateRoot, metadata] = await Promise.all([
    realpath(workspace.root),
    realpath(candidate.root),
    lstat(candidate.root),
  ]);
  if (
    dirname(ownedCandidateRoot) !== ownedWorkspaceRoot ||
    !metadata.isDirectory() ||
    metadata.isSymbolicLink() ||
    (process.platform !== "win32" &&
      ((metadata.mode & 0o777) !== 0o700 ||
        typeof process.getuid !== "function" ||
        metadata.uid !== process.getuid()))
  ) {
    throw new TypeError("Invalid media candidate");
  }
}

async function openExclusive(path: string): Promise<FileHandle> {
  const noFollow =
    typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  const handle = await open(
    path,
    constants.O_CREAT |
      constants.O_EXCL |
      constants.O_WRONLY |
      noFollow,
    0o600,
  );
  const metadata = await handle.stat();
  if (!metadata.isFile() || metadata.nlink !== 1) {
    await handle.close();
    throw new TypeError("Invalid media candidate");
  }
  return handle;
}

async function verifyCandidateUnchanged(
  candidate: DownloadedCandidate,
  expectedDigest: string,
  scope: DownloadOperationScope,
  correlationId: string,
): Promise<void> {
  scope.throwIfInterrupted(correlationId);
  const noFollow =
    typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  let handle: FileHandle | undefined;
  try {
    handle = await open(candidate.candidate.path, constants.O_RDONLY | noFollow);
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.nlink !== 1) {
      throw new TypeError("Invalid media candidate");
    }
    const bytes = await readHandleExactly(
      handle,
      candidate.bytes.byteLength,
      candidate.bytes.byteLength,
    );
    scope.throwIfInterrupted(correlationId);
    if (
      bytes.byteLength !== candidate.bytes.byteLength ||
      !bytes.equals(candidate.bytes) ||
      sha256(bytes) !== expectedDigest
    ) {
      throw integrityError(correlationId);
    }
  } catch (error) {
    if (error instanceof DownloadExecutionError) {
      throw error;
    }
    throw integrityError(correlationId);
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function writeAll(handle: FileHandle, bytes: Uint8Array, position: number): Promise<void> {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const result = await handle.write(
      bytes,
      offset,
      bytes.byteLength - offset,
      position + offset,
    );
    if (result.bytesWritten <= 0) {
      throw new Error("Candidate write failed");
    }
    offset += result.bytesWritten;
  }
}

async function readCandidateExactly(
  path: string,
  expectedSize: number,
  maxBytes: number,
): Promise<Buffer> {
  const noFollow =
    typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  let handle: FileHandle | undefined;
  try {
    handle = await open(path, constants.O_RDONLY | noFollow);
    const metadata = await handle.stat();
    if (
      !metadata.isFile() ||
      metadata.nlink !== 1 ||
      metadata.size !== expectedSize
    ) {
      throw new TypeError("Invalid media candidate");
    }
    return await readHandleExactly(handle, expectedSize, maxBytes);
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function readHandleExactly(
  handle: FileHandle,
  expectedSize: number,
  maxBytes: number,
): Promise<Buffer> {
  if (
    !Number.isSafeInteger(expectedSize) ||
    expectedSize <= 0 ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes <= 0 ||
    expectedSize > maxBytes
  ) {
    throw new TypeError("Invalid media candidate");
  }
  const storage = Buffer.alloc(expectedSize + 1);
  let offset = 0;
  try {
    while (offset < storage.byteLength) {
      const remaining = storage.byteLength - offset;
      const result = await handle.read(storage, offset, remaining, offset);
      if (
        !Number.isSafeInteger(result.bytesRead) ||
        result.bytesRead < 0 ||
        result.bytesRead > remaining
      ) {
        throw new TypeError("Invalid media candidate");
      }
      if (result.bytesRead === 0) break;
      offset += result.bytesRead;
    }
    if (offset !== expectedSize) throw new TypeError("Invalid media candidate");
    return storage.subarray(0, expectedSize);
  } catch (error) {
    storage.fill(0);
    throw error;
  }
}

function closeIterator(iterator: AsyncIterator<Uint8Array>): void {
  try {
    void Promise.resolve(iterator.return?.()).catch(() => undefined);
  } catch {
    // The stable download diagnostic remains authoritative.
  }
}

export function validateImage(
  bytes: Uint8Array,
  mime: string,
  correlationId: string,
  canvasPixels = currentDownloadLimits().canvasPixels,
): ImageDimensions {
  let dimensions: ImageDimensions;
  try {
    switch (mime) {
      case "image/png":
        dimensions = validatePng(bytes, canvasPixels);
        break;
      case "image/jpeg":
        dimensions = validateJpeg(bytes, canvasPixels);
        break;
      case "image/webp":
        dimensions = validateWebp(bytes, canvasPixels);
        break;
      default:
        throw new Error("Unsupported image");
    }
  } catch {
    throw inputError(correlationId);
  }
  if (!validDimensions(dimensions, canvasPixels)) {
    throw inputError(correlationId);
  }
  return dimensions;
}

function ownImageDimensions(
  value: DownloadImageDimensions,
  correlationId: string,
): ImageDimensions {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw inputError(correlationId);
  }
  let height: unknown;
  let width: unknown;
  try {
    ({ height, width } = value as unknown as Record<string, unknown>);
  } catch {
    throw inputError(correlationId);
  }
  const dimensions = { height, width } as ImageDimensions;
  if (!validDimensions(dimensions)) {
    throw inputError(correlationId);
  }
  return Object.freeze(dimensions);
}

function validatePng(bytes: Uint8Array, canvasPixels: number): ImageDimensions {
  const data = Buffer.from(bytes);
  const signature = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  if (data.byteLength < 45 || !data.subarray(0, 8).equals(signature)) {
    throw new Error("Invalid PNG");
  }
  let offset = 8;
  let dimensions: ImageDimensions | undefined;
  let sawIend = false;
  while (offset < data.byteLength) {
    if (data.byteLength - offset < 12) {
      throw new Error("Invalid PNG");
    }
    const length = data.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (!Number.isSafeInteger(end) || end > data.byteLength) {
      throw new Error("Invalid PNG");
    }
    const type = data.toString("ascii", offset + 4, offset + 8);
    if (!/^[A-Za-z]{4}$/u.test(type)) {
      throw new Error("Invalid PNG");
    }
    if (dimensions === undefined) {
      if (type !== "IHDR" || length !== 13) {
        throw new Error("Invalid PNG");
      }
      dimensions = Object.freeze({
        height: data.readUInt32BE(offset + 12),
        width: data.readUInt32BE(offset + 8),
      });
      if (!validDimensions(dimensions, canvasPixels)) {
        throw new Error("Invalid PNG");
      }
    } else if (type === "IHDR") {
      throw new Error("Invalid PNG");
    }
    if (type === "IEND") {
      if (length !== 0 || end !== data.byteLength) {
        throw new Error("Invalid PNG");
      }
      sawIend = true;
    }
    offset = end;
  }
  if (dimensions === undefined || !sawIend) {
    throw new Error("Invalid PNG");
  }
  const decoded = PNG.sync.read(data, { checkCRC: true });
  if (
    decoded.width !== dimensions.width ||
    decoded.height !== dimensions.height
  ) {
    throw new Error("Invalid PNG");
  }
  return dimensions;
}

function validateJpeg(bytes: Uint8Array, canvasPixels: number): ImageDimensions {
  const data = Buffer.from(bytes);
  if (
    data.byteLength < 4 ||
    data[0] !== 0xff ||
    data[1] !== 0xd8
  ) {
    throw new Error("Invalid JPEG");
  }
  let offset = 2;
  let dimensions: ImageDimensions | undefined;
  for (;;) {
    if (offset >= data.byteLength || data[offset] !== 0xff) {
      throw new Error("Invalid JPEG");
    }
    while (offset < data.byteLength && data[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= data.byteLength) {
      throw new Error("Invalid JPEG");
    }
    const marker = data[offset]!;
    offset += 1;
    if (marker === 0xd9) {
      if (offset !== data.byteLength || dimensions === undefined) {
        throw new Error("Invalid JPEG");
      }
      return dimensions;
    }
    if (marker === 0x00 || marker === 0xd8) {
      throw new Error("Invalid JPEG");
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (data.byteLength - offset < 2) {
      throw new Error("Invalid JPEG");
    }
    const length = data.readUInt16BE(offset);
    if (length < 2 || offset + length > data.byteLength) {
      throw new Error("Invalid JPEG");
    }
    if (isStartOfFrame(marker)) {
      if (length < 8) {
        throw new Error("Invalid JPEG");
      }
      const next = Object.freeze({
        height: data.readUInt16BE(offset + 3),
        width: data.readUInt16BE(offset + 5),
      });
      if (
        !validDimensions(next, canvasPixels) ||
        (dimensions !== undefined &&
          (dimensions.width !== next.width ||
            dimensions.height !== next.height))
      ) {
        throw new Error("Invalid JPEG");
      }
      dimensions = next;
    }
    offset += length;
    if (marker === 0xda) {
      offset = scanJpegEntropy(data, offset);
    }
  }
}

function scanJpegEntropy(data: Buffer, offset: number): number {
  let cursor = offset;
  while (cursor < data.byteLength) {
    if (data[cursor] !== 0xff) {
      cursor += 1;
      continue;
    }
    const markerStart = cursor;
    while (cursor < data.byteLength && data[cursor] === 0xff) {
      cursor += 1;
    }
    if (cursor >= data.byteLength) {
      throw new Error("Invalid JPEG");
    }
    const marker = data[cursor]!;
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
      cursor += 1;
      continue;
    }
    return markerStart;
  }
  throw new Error("Invalid JPEG");
}

function isStartOfFrame(marker: number): boolean {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  );
}

function validateWebp(bytes: Uint8Array, canvasPixels: number): ImageDimensions {
  const data = Buffer.from(bytes);
  if (
    data.byteLength < 20 ||
    data.toString("ascii", 0, 4) !== "RIFF" ||
    data.toString("ascii", 8, 12) !== "WEBP" ||
    data.readUInt32LE(4) !== data.byteLength - 8
  ) {
    throw new Error("Invalid WebP");
  }
  let offset = 12;
  let dimensions: ImageDimensions | undefined;
  while (offset < data.byteLength) {
    if (data.byteLength - offset < 8) {
      throw new Error("Invalid WebP");
    }
    const type = data.toString("ascii", offset, offset + 4);
    const length = data.readUInt32LE(offset + 4);
    const dataOffset = offset + 8;
    const end = dataOffset + length;
    const paddedEnd = end + (length % 2);
    if (
      !Number.isSafeInteger(paddedEnd) ||
      paddedEnd > data.byteLength
    ) {
      throw new Error("Invalid WebP");
    }
    const next = webpDimensions(data, type, dataOffset, length);
    if (next !== undefined) {
      if (
        !validDimensions(next, canvasPixels) ||
        (dimensions !== undefined &&
          (dimensions.width !== next.width ||
            dimensions.height !== next.height))
      ) {
        throw new Error("Invalid WebP");
      }
      dimensions = next;
    }
    offset = paddedEnd;
  }
  if (offset !== data.byteLength || dimensions === undefined) {
    throw new Error("Invalid WebP");
  }
  return dimensions;
}

function webpDimensions(
  data: Buffer,
  type: string,
  offset: number,
  length: number,
): ImageDimensions | undefined {
  if (type === "VP8X") {
    if (length !== 10) {
      throw new Error("Invalid WebP");
    }
    return Object.freeze({
      height: 1 + readUint24Le(data, offset + 7),
      width: 1 + readUint24Le(data, offset + 4),
    });
  }
  if (type === "VP8 ") {
    if (
      length < 10 ||
      data[offset + 3] !== 0x9d ||
      data[offset + 4] !== 0x01 ||
      data[offset + 5] !== 0x2a
    ) {
      throw new Error("Invalid WebP");
    }
    return Object.freeze({
      height: data.readUInt16LE(offset + 8) & 0x3fff,
      width: data.readUInt16LE(offset + 6) & 0x3fff,
    });
  }
  if (type === "VP8L") {
    if (length < 5 || data[offset] !== 0x2f) {
      throw new Error("Invalid WebP");
    }
    const bits = data.readUInt32LE(offset + 1);
    return Object.freeze({
      height: 1 + ((bits >>> 14) & 0x3fff),
      width: 1 + (bits & 0x3fff),
    });
  }
  return undefined;
}

function readUint24Le(data: Buffer, offset: number): number {
  return data[offset]! | (data[offset + 1]! << 8) | (data[offset + 2]! << 16);
}

function validDimensions(dimensions: ImageDimensions, canvasPixels = currentDownloadLimits().canvasPixels): boolean {
  const maxImageAxis = Math.floor(Math.sqrt(canvasPixels));
  return (
    Number.isInteger(dimensions.width) &&
    Number.isInteger(dimensions.height) &&
    dimensions.width > 0 &&
    dimensions.height > 0 &&
    dimensions.width <= maxImageAxis &&
    dimensions.height <= maxImageAxis &&
    dimensions.width * dimensions.height <= canvasPixels
  );
}

function probeMatchesRole(
  probe: NormalizedProbe,
  kind: Exclude<DownloadMediaKind, "image">,
  mime: string,
): boolean {
  const audioStreams = probe.streams.filter(
    (stream) => stream.codec_type === "audio",
  );
  const videoStreams = probe.streams.filter(
    (stream) => stream.codec_type === "video",
  );
  const formats = probe.format.format_name.split(",");
  if (kind === "audio") {
    return (
      mime === "audio/mpeg" &&
      formats.includes("mp3") &&
      audioStreams.length > 0 &&
      videoStreams.length === 0
    );
  }
  return (
    mime === "video/mp4" &&
    formats.includes("mp4") &&
    videoStreams.length === 1
  );
}

function parseMimeEssence(value: string): string | undefined {
  let offset = 0;
  const readToken = (): string | undefined => {
    const start = offset;
    while (
      offset < value.length &&
      mimeTokenPattern.test(value[offset]!)
    ) {
      offset += 1;
    }
    return offset === start ? undefined : value.slice(start, offset);
  };
  const skipWhitespace = () => {
    while (value[offset] === " " || value[offset] === "\t") {
      offset += 1;
    }
  };

  skipWhitespace();
  const type = readToken();
  if (type === undefined || value[offset] !== "/") {
    return undefined;
  }
  offset += 1;
  const subtype = readToken();
  if (subtype === undefined) {
    return undefined;
  }
  skipWhitespace();
  while (offset < value.length) {
    if (value[offset] !== ";") {
      return undefined;
    }
    offset += 1;
    skipWhitespace();
    if (readToken() === undefined) {
      return undefined;
    }
    skipWhitespace();
    if (value[offset] !== "=") {
      return undefined;
    }
    offset += 1;
    skipWhitespace();
    if (value[offset] === "\"") {
      offset += 1;
      let closed = false;
      while (offset < value.length) {
        const character = value[offset]!;
        offset += 1;
        if (character === "\"") {
          closed = true;
          break;
        }
        if (character === "\\") {
          if (offset >= value.length) {
            return undefined;
          }
          offset += 1;
        } else if (
          character.charCodeAt(0) < 0x20 ||
          character.charCodeAt(0) === 0x7f
        ) {
          return undefined;
        }
      }
      if (!closed) {
        return undefined;
      }
    } else if (readToken() === undefined) {
      return undefined;
    }
    skipWhitespace();
  }
  return `${type.toLowerCase()}/${subtype.toLowerCase()}`;
}

function mediaKindForMime(mime: string): DownloadMediaKind | undefined {
  switch (mime) {
    case "audio/mpeg":
      return "audio";
    case "image/jpeg":
    case "image/png":
    case "image/webp":
      return "image";
    case "video/mp4":
      return "video";
    default:
      return undefined;
  }
}

function directOutputKindForMime(
  mime: string,
): DownloadMediaKind | undefined {
  switch (mime) {
    case "audio/mpeg":
      return "audio";
    case "image/gif":
    case "image/jpeg":
    case "image/png":
    case "image/webp":
      return "image";
    case "video/mp4":
    case "video/quicktime":
    case "video/webm":
      return "video";
    default:
      return undefined;
  }
}

function extensionForMime(mime: string): string {
  switch (mime) {
    case "audio/mpeg":
      return "mp3";
    case "image/gif":
      return "gif";
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    case "video/mp4":
      return "mp4";
    case "video/quicktime":
      return "mov";
    case "video/webm":
      return "webm";
    default:
      throw new TypeError("Unsupported media MIME");
  }
}

function isDownloadMediaKind(value: unknown): value is DownloadMediaKind {
  return value === "audio" || value === "image" || value === "video";
}

function isAsyncIterable(value: unknown): value is AsyncIterable<Uint8Array> {
  return (
    value !== null &&
    typeof value === "object" &&
    Symbol.asyncIterator in value &&
    typeof (value as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] ===
      "function"
  );
}

function onlyKeys(
  value: object,
  allowed: readonly string[],
): boolean {
  const allowedSet = new Set(allowed);
  return (
    Object.getOwnPropertySymbols(value).length === 0 &&
    Object.keys(value).every((key) => allowedSet.has(key))
  );
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function safeCancel(value: unknown): void {
  if (
    value !== null &&
    typeof value === "object" &&
    "cancel" in value &&
    typeof value.cancel === "function"
  ) {
    try {
      value.cancel();
    } catch {
      // Late or malformed responses cannot change the settled result.
    }
  }
}

function diagnosticOf(error: unknown): MediaDiagnostic | undefined {
  if (
    error === null ||
    typeof error !== "object" ||
    !("diagnostic" in error) ||
    error.diagnostic === null ||
    typeof error.diagnostic !== "object"
  ) {
    return undefined;
  }
  const diagnostic = error.diagnostic as {
    readonly code?: unknown;
    readonly detail?: unknown;
  };
  return typeof diagnostic.code === "string" &&
    typeof diagnostic.detail === "string"
    ? (diagnostic as MediaDiagnostic)
    : undefined;
}

function requestError(
  kind: DownloadRequestFailureKind,
  correlationId: string,
): DownloadExecutionError {
  if (kind === "timeout") {
    return timeoutError(correlationId);
  }
  if (kind === "cancelled") {
    return cancelledError(correlationId);
  }
  return policyError(correlationId);
}

function normalizeDownloadError(
  error: unknown,
  correlationId: string,
  scope: DownloadOperationScope,
): DownloadExecutionError {
  try {
    scope.throwIfInterrupted(correlationId);
  } catch (interruption) {
    return interruption as DownloadExecutionError;
  }
  if (error instanceof DownloadExecutionError) {
    return error;
  }
  if (error instanceof DownloadRequestError) {
    return requestError(error.kind, correlationId);
  }
  return inputError(correlationId);
}

function downloadDiagnostic(
  correlationId: string,
  code: MediaDiagnosticCode,
  detail: string,
): MediaDiagnostic {
  return Object.freeze({
    code,
    correlation_id: correlationId,
    detail,
    retryable: false,
    stage: "download",
  });
}

function inputError(
  correlationId: string,
  preserveWorkspace = false,
): DownloadExecutionError {
  return new DownloadExecutionError(
    downloadDiagnostic(
      correlationId,
      "MEDIA_INPUT_INVALID",
      "Downloaded media is invalid",
    ),
    preserveWorkspace,
  );
}

function policyError(correlationId: string): DownloadExecutionError {
  return new DownloadExecutionError(
    downloadDiagnostic(
      correlationId,
      "DOWNLOAD_POLICY_DENIED",
      "Download policy denied",
    ),
  );
}

function integrityError(correlationId: string): DownloadExecutionError {
  return new DownloadExecutionError(
    downloadDiagnostic(
      correlationId,
      "DOWNLOAD_INTEGRITY_FAILED",
      "Download integrity verification failed",
    ),
  );
}

function timeoutError(correlationId: string): DownloadExecutionError {
  return new DownloadExecutionError(
    downloadDiagnostic(
      correlationId,
      "MEDIA_TIMEOUT",
      "Download timed out",
    ),
  );
}

function cancelledError(correlationId: string): DownloadExecutionError {
  return new DownloadExecutionError(
    downloadDiagnostic(
      correlationId,
      "MEDIA_CANCELLED",
      "Download was cancelled",
    ),
  );
}
