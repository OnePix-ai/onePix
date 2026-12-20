import { partnerMediaType } from "../dashscope/partner-video.js";
import { bailianPartnerVideo, happyWanLocalMedia, isDashScopeWan3Selection, isHappyWanSelection, videoSourceRolesForSelection, videoGenerationMediaUrlSchema } from "@onepix/domain";
import { createBeaconUploader } from "./beacon-video-upload.js";
import { consumeHappyWanPolicyUpload } from "../internal/happywan-upload-authority.js";
import { createHash, randomBytes } from "node:crypto";
import { isProxy as nodeIsProxy } from "node:util/types";

import {
  ProviderOperationError,
  bailianWorkspaceRegion,
  type CredentialRequest,
  type SafeProviderProxy,
  type StrictJsonRecord,
  type StrictJsonValue,
  safeProviderProfileV4Schema,
  type SafeProviderProfileV4,
  type ProviderConfigSnapshot,
} from "@onepix/model-ports";

import { parseWaveSpeedUploadTicket, type WaveSpeedUploadTicket } from "../wavespeed/upload-submission.js";
import { verifyProviderConfigSnapshot } from "../core/snapshot.js";
import { canonicalProviderJson } from "../core/canonical-json.js";
import type { ProviderOperationSemantics } from "../core/operation.js";
import type {
  ProviderHttpLimits,
  ProviderHttpRequest,
  ProviderHttpResponse,
} from "../http/contracts.js";
import {
  observeProviderMediaHttpTransportBody,
  readProviderMediaHttpTransportBodyObserver,
  readProviderMediaHttpTransportTestLimits,
} from "../internal/provider-media-http-transport-test-seam.js";
import {
  assertCanonicalKlingJpegBase64,
  isAuthorizedKlingMediaSubmission,
} from "../kling/media-submission.js";
import { isValidOpenAiImageEditMultipartPrompt, OPENAI_IMAGE_EDIT_PATH } from "../openai-image/request.js";
import {
  MAX_PROVIDER_REQUEST_BODY_BYTES,
  ProviderHttpTransportRuntime,
  configInvalid,
  readProviderHttpLocalRejection,
  snapshotProviderHttpRequest,
  timeout,
  type PreparedProviderHttpRequestBody,
  type ProviderHttpTransportOptions,
  type ProviderTransportClock,
} from "./http-transport.js";
import {
  snapshotExactOwnDataArray,
  snapshotExactOwnDataRecord,
  snapshotOwnDataEntries,
} from "./untrusted-snapshot.js";

const directMediaUploadGrantBrand = Symbol("directMediaUploadGrant");
const waveSpeedUploadAuthorityBrand = Symbol("waveSpeedUploadAuthority");
const NativeWeakMap = WeakMap;
const NativeWeakSet = WeakSet;
const reflectApply = Reflect.apply;
const uint8ArrayFill = Uint8Array.prototype.fill;
const weakMapGet = WeakMap.prototype.get;
const weakMapSet = WeakMap.prototype.set;
const weakMapDelete = WeakMap.prototype.delete;
const weakSetAdd = WeakSet.prototype.add;
const weakSetHas = WeakSet.prototype.has;
const isProxy = nodeIsProxy;
const authenticGrantIssuers = new NativeWeakSet<object>();

export const MAX_PROVIDER_MEDIA_FILES = 16;
export const MAX_PROVIDER_MEDIA_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_PROVIDER_MEDIA_IMAGE_TOTAL_BYTES = 64 * 1024 * 1024;
export const MAX_PROVIDER_MEDIA_AUDIO_BYTES = 20 * 1024 * 1024;
export const MAX_PROVIDER_MEDIA_VIDEO_BYTES = 128 * 1024 * 1024;
export const MAX_PROVIDER_MEDIA_TOTAL_BYTES = 160 * 1024 * 1024;
export const MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES = 20 * 1024 * 1024;
export const MAX_PROVIDER_MEDIA_JSON_BODY_BYTES = 64 * 1024 * 1024;

const MAX_PROVIDER_MEDIA_MULTIPART_BODY_BYTES = MAX_PROVIDER_MEDIA_TOTAL_BYTES + (1024 * 1024);
const MAX_MEDIA_FIELDS = 16;
const MAX_MEDIA_FIELD_VALUE_LENGTH = 4_096;
const MAX_MEDIA_JSON_VALUES = 100_000;
const SAFE_PART_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u;
const SAFE_FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
type LocalMediaRejectionReason = NonNullable<ReturnType<typeof readProviderHttpLocalRejection>> | "request-configuration";
const localMediaRejections = new WeakMap<ProviderOperationError, { request: ProviderMediaHttpRequest; reason: LocalMediaRejectionReason }>();

/** Bridge the exact media input to the runtime's private request snapshot. */
export function readProviderMediaLocalRejection(error: ProviderOperationError, request: ProviderMediaHttpRequest): LocalMediaRejectionReason | undefined {
  const rejection = localMediaRejections.get(error);
  return rejection?.request === request ? rejection.reason : undefined;
}

const MIME_BY_KIND = Object.freeze({
  audio: new Set(["audio/aac", "audio/flac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/webm", "audio/x-wav"]),
  image: new Set(["image/bmp", "image/gif", "image/jpeg", "image/png", "image/webp", "image/tiff", "image/heic", "image/heif"]),
  video: new Set(["video/mp4", "video/quicktime", "video/webm"]),
});

export type DirectMediaUploadKind = "audio" | "image" | "video";

export interface DirectMediaUploadGrant {
  readonly [directMediaUploadGrantBrand]: true;
  readonly byte_length: number;
  readonly content_type: string;
  readonly filename: string;
  open(signal: AbortSignal): AsyncIterable<Uint8Array>;
}

export interface DirectMediaUploadGrantSource {
  readonly byte_length: number;
  readonly content_type: string;
  readonly filename: string;
  readonly kind: DirectMediaUploadKind;
  open(signal: AbortSignal): AsyncIterable<Uint8Array>;
}

export interface DirectMediaUploadGrantIssuer {
  issue(source: DirectMediaUploadGrantSource): DirectMediaUploadGrant;
}

export interface ProviderMediaHttpMultipartFile {
  readonly field: string;
  readonly grant: DirectMediaUploadGrant;
}

export interface ProviderMediaHttpMultipart {
  readonly fields: Readonly<Record<string, string>>;
  readonly files: readonly ProviderMediaHttpMultipartFile[];
}

export interface WaveSpeedUploadAuthority { readonly [waveSpeedUploadAuthorityBrand]: true; }
interface WaveSpeedUploadAuthorityState {
  readonly profile_id: string;
  readonly credential_ref: string;
  readonly origin: string;
  readonly proxy: SafeProviderProxy | null;
  readonly snapshot_id: string;
  readonly profile_json: string;
  readonly snapshot_json: string;
}
export interface ProviderMediaHttpRequest {
  readonly credential?: CredentialRequest;
  readonly deadline_at_ms: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly json?: StrictJsonRecord;
  readonly klingMediaSubmission?: object;
  /** Authentic source carried only on the authenticated upload-ticket request. */
  readonly waveSpeedUploadSource?: DirectMediaUploadGrant;
  readonly waveSpeedUploadAuthority?: WaveSpeedUploadAuthority;
  /** Consumes the same transport's authenticated receipt exactly once. */
  readonly waveSpeedUpload?: { readonly ticket: ProviderHttpResponse; readonly grant: DirectMediaUploadGrant; readonly profile_id: string };
  readonly limits: ProviderHttpLimits;
  readonly method: "DELETE" | "GET" | "POST";
  readonly multipart?: ProviderMediaHttpMultipart;
  readonly operation: ProviderOperationSemantics;
  readonly origin: string;
  readonly path: string;
  readonly proxy: SafeProviderProxy | null;
  readonly query?: ProviderHttpRequest["query"];
  readonly redirectPolicy?: "reject";
}

export type ProviderMediaHttpTransportOptions = ProviderHttpTransportOptions;

export interface ProviderMediaHttpTransport {
  request(
    input: ProviderMediaHttpRequest,
    signal: AbortSignal,
  ): Promise<ProviderHttpResponse>;
}

export interface ProviderMediaHttpBoundary {
  readonly grantIssuer: DirectMediaUploadGrantIssuer;
  createBeaconVideoUpload(
    options: ProviderMediaHttpTransportOptions,
    enabled: () => Promise<boolean>,
  ): (grants: readonly DirectMediaUploadGrant[], limits: ProviderHttpLimits, proxy: SafeProviderProxy | null, signal: AbortSignal) => Promise<readonly string[]>;
  issueWaveSpeedUploadAuthority(profile: SafeProviderProfileV4, snapshot: ProviderConfigSnapshot): WaveSpeedUploadAuthority;
  createTransport(options: ProviderMediaHttpTransportOptions): ProviderMediaHttpTransport;
}

interface DirectMediaUploadGrantState {
  readonly byteLength: number;
  readonly contentType: string;
  readonly filename: string;
  readonly kind: DirectMediaUploadKind;
  readonly nonce: Uint8Array;
  readonly open: DirectMediaUploadGrantSource["open"];
}

interface MediaLimits {
  readonly maxDataUrlDecodedBytes: number;
  readonly maxJsonBodyBytes: number;
}

interface SnapshotMultipartFile {
  readonly header: Uint8Array;
  readonly state: DirectMediaUploadGrantState;
}

interface SnapshotMultipart {
  readonly boundary: string;
  readonly closing: Uint8Array;
  readonly contentLength: number;
  readonly fields: readonly Uint8Array[];
  readonly files: readonly SnapshotMultipartFile[];
}

interface SnapshotMediaRequest {
  body(signal: AbortSignal): PreparedProviderHttpRequestBody;
  cleanup(): Promise<void> | void;
  readonly request: ProviderHttpRequest;
}

interface PreparedKlingMediaJson {
  readonly controlJson: StrictJsonRecord;
  readonly image: string;
}

class DirectMediaUploadGrantIssuerImpl implements DirectMediaUploadGrantIssuer {
  readonly #grants: WeakMap<object, DirectMediaUploadGrantState>;

  constructor(grants: WeakMap<object, DirectMediaUploadGrantState>) {
    this.#grants = grants;
  }

  issue(source: DirectMediaUploadGrantSource): DirectMediaUploadGrant {
    const snapshot = snapshotGrantSource(source);
    const state: DirectMediaUploadGrantState = Object.freeze({
      byteLength: snapshot.byte_length,
      contentType: snapshot.content_type,
      filename: snapshot.filename,
      kind: snapshot.kind,
      nonce: new Uint8Array(randomBytes(16)),
      open: snapshot.open,
    });
    let grant!: DirectMediaUploadGrant;
    grant = Object.freeze({
      [directMediaUploadGrantBrand]: true as const,
      byte_length: state.byteLength,
      content_type: state.contentType,
      filename: state.filename,
      open(signal: AbortSignal) {
        if (!(signal instanceof AbortSignal)) throw new TypeError("Media upload signal is invalid");
        return state.open(signal);
      },
    });
    reflectApply(weakMapSet, this.#grants, [grant, state]);
    return grant;
  }
}

export function isAuthenticDirectMediaUploadGrantIssuer(
  value: unknown,
): value is DirectMediaUploadGrantIssuer {
  return (
    value !== null &&
    typeof value === "object" &&
    !isProxy(value) &&
    reflectApply(weakSetHas, authenticGrantIssuers, [value])
  );
}

class ProviderMediaHttpTransportImpl implements ProviderMediaHttpTransport {
  readonly #clock: ProviderTransportClock;
  readonly #grants: WeakMap<object, DirectMediaUploadGrantState>;
  readonly #limits: MediaLimits;
  readonly #runtime: ProviderHttpTransportRuntime;
  readonly #bodyObserver: ((body: Uint8Array) => void) | undefined;
  readonly #waveSpeedTickets = new NativeWeakMap<object, { readonly source: DirectMediaUploadGrant; readonly origin: string; readonly profile_id: string; readonly proxy: SafeProviderProxy | null; readonly ticket: WaveSpeedUploadTicket }>();
  readonly #waveSpeedAuthorities: WeakMap<object, WaveSpeedUploadAuthorityState>;

  constructor(
    options: ProviderMediaHttpTransportOptions,
    grants: WeakMap<object, DirectMediaUploadGrantState>,
    authorities: WeakMap<object, WaveSpeedUploadAuthorityState>,
  ) {
    this.#waveSpeedAuthorities = authorities;
    this.#clock = options.clock ?? { now: Date.now };
    this.#grants = grants;
    this.#limits = mediaLimitsFor(options);
    this.#runtime = new ProviderHttpTransportRuntime(
      options,
      MAX_PROVIDER_MEDIA_JSON_BODY_BYTES,
    );
    this.#bodyObserver = readProviderMediaHttpTransportBodyObserver(options);
  }

  async request(
    input: ProviderMediaHttpRequest,
    signal: AbortSignal,
  ): Promise<ProviderHttpResponse> {
    let snapshot: SnapshotMediaRequest | undefined;
    let creatingSnapshot = false;
    try {
      const candidate = snapshotExactOwnDataRecord(input,
        ["deadline_at_ms", "headers", "limits", "method", "operation", "origin", "path", "proxy"],
        ["credential", "json", "klingMediaSubmission", "multipart", "query", "redirectPolicy", "waveSpeedUpload", "waveSpeedUploadSource", "waveSpeedUploadAuthority"]);
      if (candidate.waveSpeedUpload !== undefined) return await this.#uploadWaveSpeed({ ...candidate } as unknown as ProviderMediaHttpRequest, signal);
      creatingSnapshot = true;
      snapshot = snapshotMediaRequest(
        { ...candidate } as unknown as ProviderMediaHttpRequest,
        this.#clock,
        this.#limits,
        this.#grants,
        this.#bodyObserver,
        consumeHappyWanPolicyUpload(input),
      );
      creatingSnapshot = false;
      const source = candidate.waveSpeedUploadSource as DirectMediaUploadGrant | undefined;
      if (source === undefined && (snapshot.request.path === "/api/v3/media/uploads" || candidate.waveSpeedUploadAuthority !== undefined)) throw configInvalid();
      const declaration = source === undefined ? undefined : this.#waveSpeedDeclaration(snapshot.request, source, candidate.waveSpeedUploadAuthority);
      const response = await this.#runtime.request(
        snapshot.request,
        signal,
        (_secret, scopeSignal) => snapshot!.body(scopeSignal),
      );
      if (source !== undefined && declaration !== undefined && response.status >= 200 && response.status < 300) {
        const ticket = parseWaveSpeedUploadTicket(response.body, declaration, this.#clock.now());
        reflectApply(weakMapSet, this.#waveSpeedTickets, [response, Object.freeze({ source, origin: snapshot.request.origin, profile_id: snapshot.request.credential!.purpose.profile_id, proxy: snapshot.request.proxy, ticket })]);
      }
      return response;
    } catch (error) {
      if (error instanceof ProviderOperationError) {
        const reason = creatingSnapshot && error.failure.code === "CONFIG_INVALID" && error.failure.phase === "configure" &&
            !error.failure.retryable ? "request-configuration"
          : snapshot && readProviderHttpLocalRejection(error, snapshot.request);
        if (reason) localMediaRejections.set(error, { request: input, reason });
        throw error;
      }
      throw configInvalid();
    } finally {
      await snapshot?.cleanup();
    }
  }

  #waveSpeedDeclaration(input: ProviderHttpRequest, source: DirectMediaUploadGrant, authorityValue: unknown) {
    if (authorityValue === null || typeof authorityValue !== "object" || isProxy(authorityValue)) throw configInvalid();
    const authority = reflectApply(weakMapGet, this.#waveSpeedAuthorities, [authorityValue]) as WaveSpeedUploadAuthorityState | undefined;
    if (authority === undefined || input.origin !== authority.origin || input.credential?.credential_ref !== authority.credential_ref || input.credential.purpose.profile_id !== authority.profile_id || canonicalProviderJson(input.proxy) !== canonicalProviderJson(authority.proxy)) throw configInvalid();
    const state = reflectApply(weakMapGet, this.#grants, [source]) as DirectMediaUploadGrantState | undefined;
    if (state === undefined || input.method !== "POST" || input.path !== "/api/v3/media/uploads" || input.operation !== "non-idempotent-submit" || input.credential?.purpose.provider_id !== "wavespeed" || input.credential.placements.length !== 1 || input.credential.placements[0]?.kind !== "bearer" || input.multipart !== undefined || input.query !== undefined) throw configInvalid();
    assertPerKindLimit(state);
    const json = snapshotExactOwnDataRecord(input.json, ["filename", "size", "content_type"]);
    if (json.filename !== state.filename || json.size !== state.byteLength || json.content_type !== state.contentType || state.byteLength > 209_715_200) throw configInvalid();
    return Object.freeze({ size: state.byteLength, content_type: state.contentType, kind: state.kind });
  }

  async #uploadWaveSpeed(input: ProviderMediaHttpRequest, signal: AbortSignal): Promise<ProviderHttpResponse> {
    const candidate = snapshotExactOwnDataRecord(input, ["deadline_at_ms", "headers", "limits", "method", "operation", "origin", "path", "proxy", "waveSpeedUpload"], ["redirectPolicy", "credential", "json"]);
    const upload = snapshotExactOwnDataRecord(candidate.waveSpeedUpload, ["ticket", "grant", "profile_id"]);
    if (upload.ticket === null || typeof upload.ticket !== "object" || upload.grant === null || typeof upload.grant !== "object") throw configInvalid();
    const receipt = reflectApply(weakMapGet, this.#waveSpeedTickets, [upload.ticket]) as { readonly source: DirectMediaUploadGrant; readonly origin: string; readonly profile_id: string; readonly proxy: SafeProviderProxy | null; readonly ticket: WaveSpeedUploadTicket } | undefined;
    const state = reflectApply(weakMapGet, this.#grants, [upload.grant]) as DirectMediaUploadGrantState | undefined;
    if (receipt === undefined || state === undefined || receipt.source !== upload.grant || receipt.profile_id !== upload.profile_id || receipt.origin !== candidate.origin || canonicalProviderJson(snapshotMediaProxy(candidate.proxy)) !== canonicalProviderJson(receipt.proxy) || candidate.path !== "/api/v3/media/uploads" || candidate.method !== "POST" || candidate.operation !== "idempotent-submit" || candidate.credential !== undefined || candidate.json !== undefined || Object.keys(snapshotStringRecord(candidate.headers)).length !== 0 || receipt.ticket.expires_at_ms <= this.#clock.now()) throw configInvalid();
    // Consumed even when storage fails. A fresh authenticated ticket is required.
    reflectApply(weakMapDelete, this.#waveSpeedTickets, [upload.ticket]);
    const request = snapshotMediaRequest({ deadline_at_ms: candidate.deadline_at_ms as number, headers: {}, limits: candidate.limits as ProviderHttpLimits, method: "GET", operation: "read", origin: receipt.origin, path: "/", proxy: candidate.proxy as SafeProviderProxy | null, redirectPolicy: "reject" }, this.#clock, this.#limits, this.#grants, undefined).request;
    const target = new URL(receipt.ticket.url);
    const delegated: ProviderHttpRequest = Object.freeze({ ...request, headers: receipt.ticket.headers, method: "PUT", operation: "idempotent-submit", origin: target.origin, path: target.pathname + target.search, redirectPolicy: "reject" });
    return await this.#runtime.request(delegated, signal, (_secret, scopeSignal) => ({ body: streamGrant(state, scopeSignal), headers: { "content-length": String(state.byteLength) } }));
  }
}

export function createProviderMediaHttpBoundary(): ProviderMediaHttpBoundary {
  const grants = new NativeWeakMap<object, DirectMediaUploadGrantState>();
  const authorities = new NativeWeakMap<object, WaveSpeedUploadAuthorityState>();
  const grantIssuer = Object.freeze(new DirectMediaUploadGrantIssuerImpl(grants));
  reflectApply(weakSetAdd, authenticGrantIssuers, [grantIssuer]);
  return Object.freeze({
    grantIssuer,
    createBeaconVideoUpload(options: ProviderMediaHttpTransportOptions, enabled: () => Promise<boolean>) {
      return createBeaconUploader(options, enabled, grant => {
        const source = reflectApply(weakMapGet, grants, [grant]) as DirectMediaUploadGrantState | undefined;
        if (!source || source.kind !== "video" || source.byteLength > happyWanLocalMedia.video.maxBytes) throw configInvalid();
        return { byte_length: source.byteLength, content_type: source.contentType, open: signal => streamGrant(source, signal) };
      });
    },
    issueWaveSpeedUploadAuthority(profileValue: SafeProviderProfileV4, snapshotValue: ProviderConfigSnapshot): WaveSpeedUploadAuthority {
      const profile = safeProviderProfileV4Schema.parse(profileValue) as SafeProviderProfileV4;
      const snapshot = verifyProviderConfigSnapshot(snapshotValue);
      const profileJson = canonicalProviderJson(profile);
      if (!profile.enabled || profile.provider_id !== "wavespeed" || profile.adapter.id !== "wavespeed-avatar" || profile.adapter.version !== "1.0.0" || profile.endpoint.kind !== "https" || profile.credential_kind !== "bearer" || !profile.credential_ref || snapshot.profiles.filter(entry => canonicalProviderJson(entry) === profileJson).length !== 1) throw configInvalid();
      const authority = Object.freeze({ [waveSpeedUploadAuthorityBrand]: true as const });
      reflectApply(weakMapSet, authorities, [authority, Object.freeze({ profile_id: profile.profile_id, credential_ref: profile.credential_ref, origin: profile.endpoint.origin, proxy: profile.endpoint.proxy, snapshot_id: snapshot.snapshot_id, profile_json: profileJson, snapshot_json: canonicalProviderJson(snapshot) })]);
      return authority;
    },
    createTransport(options: ProviderMediaHttpTransportOptions): ProviderMediaHttpTransport {
      return new ProviderMediaHttpTransportImpl(options, grants, authorities);
    },
  });
}

function snapshotGrantSource(source: DirectMediaUploadGrantSource): DirectMediaUploadGrantSource {
  const values = snapshotExactOwnDataRecord(
    source,
    ["byte_length", "content_type", "filename", "kind", "open"],
  );
  const byteLength = values.byte_length;
  const contentType = values.content_type;
  const filename = values.filename;
  const kind = values.kind;
  const open = values.open;
  if (
    !Number.isSafeInteger(byteLength) ||
    (byteLength as number) <= 0 ||
    typeof contentType !== "string" ||
    typeof filename !== "string" ||
    !SAFE_FILENAME.test(filename) ||
    (kind !== "audio" && kind !== "image" && kind !== "video") ||
    typeof open !== "function" ||
    !isSupportedMime(kind, contentType)
  ) {
    throw new TypeError("Media upload grant source is invalid");
  }
  return Object.freeze({
    byte_length: byteLength as number,
    content_type: contentType,
    filename,
    kind,
    open: open as DirectMediaUploadGrantSource["open"],
  });
}

function snapshotMediaRequest(
  input: ProviderMediaHttpRequest,
  clock: ProviderTransportClock,
  limits: MediaLimits,
  grants: WeakMap<object, DirectMediaUploadGrantState>,
  bodyObserver: ((body: Uint8Array) => void) | undefined,
  regionalUpload = false,
): SnapshotMediaRequest {
  try {
    const candidate = snapshotExactOwnDataRecord(
      input,
      ["deadline_at_ms", "headers", "limits", "method", "operation", "origin", "path", "proxy"],
      ["credential", "json", "klingMediaSubmission", "multipart", "query", "redirectPolicy", "waveSpeedUploadSource", "waveSpeedUploadAuthority"],
    );
    if (
      (candidate.method !== "DELETE" && candidate.method !== "GET" && candidate.method !== "POST") ||
      (candidate.operation !== "read" &&
        candidate.operation !== "idempotent-submit" &&
        candidate.operation !== "non-idempotent-submit") ||
      typeof candidate.origin !== "string" ||
      typeof candidate.path !== "string" ||
      (candidate.redirectPolicy !== undefined && candidate.redirectPolicy !== "reject")
    ) {
      throw configInvalid();
    }
    const nowMs = clock.now();
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw configInvalid();
    const deadlineAtMs = candidate.deadline_at_ms;
    if (!Number.isSafeInteger(deadlineAtMs) || (deadlineAtMs as number) <= 0) {
      throw configInvalid();
    }
    if ((deadlineAtMs as number) <= nowMs) throw timeout();
    const remainingMs = (deadlineAtMs as number) - nowMs;
    if (!Number.isSafeInteger(remainingMs) || remainingMs <= 0) throw timeout();
    const json = candidate.json === undefined
      ? undefined
      : snapshotStrictMediaJson(candidate.json);
    const multipartValue = candidate.multipart;
    if (json !== undefined && multipartValue !== undefined) throw configInvalid();
    if (candidate.klingMediaSubmission !== undefined && json === undefined) {
      throw configInvalid();
    }
    if (candidate.method === "DELETE" && (json !== undefined || multipartValue !== undefined)) {
      throw configInvalid();
    }
    const credential = candidate.credential === undefined
      ? undefined
      : snapshotMediaCredential(candidate.credential);
    if (credential !== undefined) {
      for (let index = 0; index < credential.placements.length; index += 1) {
        const kind = credential.placements[index]!.kind;
        if (kind !== "bearer" && kind !== "kling-jwt-hs256") throw configInvalid();
      }
    }
    const headers = snapshotStringRecord(candidate.headers);
    const requestLimits = snapshotMediaLimits(candidate.limits);
    const proxy = snapshotMediaProxy(candidate.proxy);
    const hasEncodedBody = json !== undefined || multipartValue !== undefined;
    if (hasEncodedBody && hasHeader(headers, "content-type")) throw configInvalid();
    if (hasHeader(headers, "content-length") || hasHeader(headers, "transfer-encoding")) {
      throw configInvalid();
    }

    const preparedKlingJson = candidate.klingMediaSubmission === undefined
      ? undefined
      : prepareKlingMediaJson({
          credential,
          grant: candidate.klingMediaSubmission,
          json: json!,
          method: candidate.method,
          operation: candidate.operation,
          origin: candidate.origin,
          path: candidate.path,
        });
    const provider = credential?.purpose.provider_id;
    const selection = { model_id: typeof json?.model === "string" ? json.model : "", provider_id: provider ?? "" };
    const hasMediaGrant = json && candidate.method === "POST" && candidate.operation === "non-idempotent-submit" &&
      credential?.placements.length === 1 && credential.placements[0]?.kind === "bearer";
    const bailianRoute = candidate.path === "/api/v1/services/aigc/video-generation/video-synthesis" &&
      ((provider === "dashscope" && typeof candidate.origin === "string" &&
        (bailianWorkspaceRegion(candidate.origin) !== undefined || (!isHappyWanSelection(selection) && !isDashScopeWan3Selection(selection) && candidate.origin === "https://dashscope.aliyuncs.com"))) ||
       (provider === "aliyun-token-plan" && candidate.origin === "https://token-plan.cn-beijing.maas.aliyuncs.com"));
    const arkRoute = candidate.origin === "https://ark.cn-beijing.volces.com" &&
      ((provider === "volcengine-ark" && candidate.path === "/api/v3/contents/generations/tasks") ||
       (provider === "volcengine-agent-plan" && candidate.path === "/api/plan/v3/contents/generations/tasks"));
    const partner = bailianPartnerVideo(selection);
    if (partner && (!hasMediaGrant || !bailianRoute || bailianWorkspaceRegion(candidate.origin) !== "cn-beijing")) throw configInvalid();
    const authorizedRoles: readonly string[] = videoSourceRolesForSelection(selection);
    let mediaControl: StrictJsonRecord | undefined;
    if (hasMediaGrant && authorizedRoles.length) {
      if (bailianRoute) mediaControl = bailianMediaControl(json, selection, authorizedRoles);
      if (arkRoute) mediaControl = arkMediaControl(json, authorizedRoles);
    }
    const requestSnapshot = snapshotProviderHttpRequest({
      ...(credential === undefined ? {} : { credential }),
      headers,
      ...(json === undefined
        ? {}
        : { json: preparedKlingJson?.controlJson ?? mediaControl ?? json }),
      limits: {
        connect_timeout_ms: Math.min(requestLimits.connect_timeout_ms, remainingMs),
        first_byte_timeout_ms: Math.min(requestLimits.first_byte_timeout_ms, remainingMs),
        idle_timeout_ms: Math.min(requestLimits.idle_timeout_ms, remainingMs),
        total_timeout_ms: Math.min(requestLimits.total_timeout_ms, remainingMs),
      },
      method: candidate.method as ProviderHttpRequest["method"],
      operation: candidate.operation as ProviderHttpRequest["operation"],
      origin: candidate.origin as string,
      path: candidate.path as string,
      proxy,
      ...(candidate.query === undefined
        ? {}
        : { query: candidate.query as NonNullable<ProviderHttpRequest["query"]> }),
      ...((candidate.redirectPolicy === "reject" || candidate.operation !== "read" || hasEncodedBody)
        ? { redirectPolicy: "reject" as const }
        : {}),
    });
    const request = preparedKlingJson === undefined
      ? requestSnapshot
      : restoreKlingMediaJson(requestSnapshot, preparedKlingJson, limits);
    if (multipartValue === undefined) {
      const encodedJson = encodeMediaJson(
        mediaControl ? json : request.json,
        mediaControl && isHappyWanSelection(selection) ? {...limits, maxDataUrlDecodedBytes:happyWanLocalMedia.image.maxBytes}
          : mediaControl && isDashScopeWan3Selection(selection) ? {...limits, maxDataUrlDecodedBytes:20 * 1024 * 1024} : limits,
        preparedKlingJson !== undefined,
      );
      if (encodedJson.body instanceof Uint8Array) {
        observeProviderMediaHttpTransportBody(bodyObserver, encodedJson.body);
      }
      return Object.freeze({
        body: () => encodedJson,
        cleanup: () => encodedJson.cleanup?.(),
        request,
      });
    }
    const openAiImageEdit = request.method === "POST" && request.path === OPENAI_IMAGE_EDIT_PATH &&
      request.operation === "non-idempotent-submit" && credential?.purpose.provider_id === "openai-image" &&
      credential.placements.length === 1 && credential.placements[0]?.kind === "bearer";
    const multipart = snapshotMultipart(multipartValue, grants, openAiImageEdit, regionalUpload);
    return Object.freeze({
      body: (signal: AbortSignal) => encodeMediaMultipart(multipart, signal),
      cleanup() {},
      request,
    });
  } catch (error) {
    if (error instanceof ProviderOperationError) throw error;
    throw configInvalid();
  }
}

/** Media locators may contain temporary signatures. Validate them in their designated slots
 * and keep them out of the control request observed by the generic transport. */
function bailianMediaControl(
  json: StrictJsonRecord,
  selection: { model_id: string; provider_id: string },
  allowed: readonly string[],
): StrictJsonRecord | undefined {
  const input = json.input;
  if (!input || typeof input !== "object" || Array.isArray(input) || !("media" in input)) return undefined;
  if (!Array.isArray(input.media) || input.media.length > 70) throw configInvalid();
  const happyWan = isHappyWanSelection(selection);
  const partner = bailianPartnerVideo(selection);
  const media = input.media.map(item => {
    const { type, url, reference_voice: voice } = snapshotExactOwnDataRecord(item, ["type", "url"], ["reference_voice"]);
    if (partner) {
      if (typeof type !== "string" || voice !== undefined || !partner.roles.some(role => partnerMediaType(partner, role) === type) ||
          !videoGenerationMediaUrlSchema.safeParse(url).success) throw configInvalid();
      return { type, url: "media" };
    }
    const videoEdit = selection.model_id === "wan2.7-videoedit";
    if (videoEdit && type === "first_clip" || selection.model_id.startsWith("wan2.7-r2v") && type === "reference_audio") throw configInvalid();
    const role = type === "video" && videoEdit ? "first_clip" : type;
    if (typeof role !== "string" || typeof type !== "string" || !allowed.includes(role) || typeof url !== "string") throw configInvalid();
    if (role === "link" && !/^https?:\/\//iu.test(url)) throw configInvalid();
    if (url.startsWith("data:")) {
      if (role === "file" || role === "reference_video" || role === "first_clip") throw configInvalid();
      if (isDashScopeWan3Selection(selection)) {
        if (role === "reference_audio" || !/^data:image\/(?:jpeg|png|webp|bmp);base64,/u.test(url)) throw configInvalid();
        assertDataUrl(url, 20 * 1024 * 1024);
      } else if (happyWan) {
        const kind = role === "reference_audio" ? "audio" : "image";
        if (!(happyWanLocalMedia[kind].mediaTypes as readonly string[]).includes(url.slice(5, url.indexOf(";")))) throw configInvalid();
        assertDataUrl(url, happyWanLocalMedia[kind].maxBytes);
      } else assertDataUrl(url, MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES);
    } else if (!videoGenerationMediaUrlSchema.safeParse(url).success) throw configInvalid();
    if (voice === undefined) return { type, url: "media" };
    if (selection.provider_id !== "dashscope" || !selection.model_id.includes("-r2v") ||
        (role !== "reference_image" && role !== "reference_video") || typeof voice !== "string") throw configInvalid();
    if (voice.startsWith("data:")) assertDataUrl(voice, MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES);
    else if (!videoGenerationMediaUrlSchema.safeParse(voice).success) throw configInvalid();
    return { type, url: "media", reference_voice: "media" };
  });
  return { ...json, input: { ...input, media } };
}

function arkMediaControl(json: StrictJsonRecord, allowed: readonly string[]): StrictJsonRecord | undefined {
  if (!Array.isArray(json.content)) return undefined;
  const content = json.content.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item) || !("type" in item) || item.type === "text") return item;
    const { type, role } = item;
    if (typeof type !== "string" || !["audio_url", "image_url", "video_url"].includes(type) ||
        typeof role !== "string" || !allowed.includes(role)) throw configInvalid();
    if (type !== (role === "reference_audio" ? "audio_url" : role === "reference_video" ? "video_url" : "image_url")) throw configInvalid();
    const entry = snapshotExactOwnDataRecord(item, ["type", "role", type]);
    const { url } = snapshotExactOwnDataRecord(entry[type], ["url"]);
    if (typeof url !== "string") throw configInvalid();
    if (url.startsWith("data:") && type !== "video_url") return item;
    if (!url.startsWith("https://") || !videoGenerationMediaUrlSchema.safeParse(url).success) throw configInvalid();
    return { type, role, [type]: { url: "media" } };
  });
  return { ...json, content };
}

function prepareKlingMediaJson(input: {
  readonly credential: CredentialRequest | undefined;
  readonly grant: unknown;
  readonly json: StrictJsonRecord;
  readonly method: unknown;
  readonly operation: unknown;
  readonly origin: unknown;
  readonly path: unknown;
}): PreparedKlingMediaJson {
  const credential = input.credential;
  if (
    input.method !== "POST" ||
    input.operation !== "non-idempotent-submit" ||
    typeof input.origin !== "string" ||
    input.path !== "/v1/videos/image2video" ||
    credential === undefined ||
    credential.placements.length !== 1 ||
    credential.placements[0]?.kind !== "kling-jwt-hs256"
  ) {
    throw configInvalid();
  }
  const entries = snapshotOwnDataEntries(input.json);
  const control: Record<string, StrictJsonValue> = {};
  let image: string | undefined;
  let modelId: string | undefined;
  for (let index = 0; index < entries.length; index += 1) {
    const [name, value] = entries[index]!;
    if (name === "image") {
      if (typeof value !== "string") throw configInvalid();
      image = value;
      Object.defineProperty(control, name, {
        enumerable: true,
        value: "",
        writable: true,
      });
      continue;
    }
    if (name === "model_name") {
      if (typeof value !== "string") throw configInvalid();
      modelId = value;
    }
    Object.defineProperty(control, name, {
      enumerable: true,
      value: value as StrictJsonValue,
      writable: true,
    });
  }
  if (
    image === undefined ||
    modelId === undefined ||
    !isAuthorizedKlingMediaSubmission(input.grant, {
      credential_ref: credential.credential_ref,
      model_id: modelId,
      origin: input.origin,
      path: input.path,
      profile_id: credential.purpose.profile_id,
      provider_id: credential.purpose.provider_id,
    })
  ) {
    throw configInvalid();
  }
  assertCanonicalKlingJpegBase64(image);
  return Object.freeze({
    controlJson: Object.freeze(control) as StrictJsonRecord,
    image,
  });
}

function restoreKlingMediaJson(
  request: ProviderHttpRequest,
  prepared: PreparedKlingMediaJson,
  limits: MediaLimits,
): ProviderHttpRequest {
  if (request.json === undefined) throw configInvalid();
  const scaffold = new TextEncoder().encode(canonicalProviderJson(request.json));
  const scaffoldByteLength = scaffold.byteLength;
  zeroOwnedMediaJson(scaffold);
  if (
    scaffoldByteLength > MAX_PROVIDER_REQUEST_BODY_BYTES ||
    scaffoldByteLength > limits.maxJsonBodyBytes - prepared.image.length
  ) {
    throw configInvalid();
  }
  const entries = snapshotOwnDataEntries(request.json);
  const json: Record<string, StrictJsonValue> = {};
  let restored = false;
  for (let index = 0; index < entries.length; index += 1) {
    const [name, value] = entries[index]!;
    Object.defineProperty(json, name, {
      enumerable: true,
      value: name === "image" ? prepared.image : value,
      writable: true,
    });
    if (name === "image") restored = true;
  }
  if (!restored) throw configInvalid();
  return Object.freeze({
    ...request,
    json: Object.freeze(json) as StrictJsonRecord,
  });
}

function encodeMediaJson(
  json: StrictJsonRecord | undefined,
  limits: MediaLimits,
  authorizedKlingMedia = false,
): PreparedProviderHttpRequestBody {
  if (json === undefined) return {};
  const dataUrlCount = assertDataUrls(json, limits.maxDataUrlDecodedBytes);
  const body = new TextEncoder().encode(canonicalProviderJson(json));
  const bodyLimit = dataUrlCount === 0 && !authorizedKlingMedia
    ? MAX_PROVIDER_REQUEST_BODY_BYTES
    : limits.maxJsonBodyBytes;
  if (body.byteLength > bodyLimit) {
    zeroOwnedMediaJson(body);
    throw configInvalid();
  }
  return Object.freeze({
    body,
    cleanup() {
      zeroOwnedMediaJson(body);
    },
    headers: Object.freeze({
      "content-length": String(body.byteLength),
      "content-type": "application/json; charset=utf-8",
    }),
  });
}

function zeroOwnedMediaJson(body: Uint8Array): void {
  reflectApply(uint8ArrayFill, body, [0]);
}

function snapshotStringRecord(value: unknown): Readonly<Record<string, string>> {
  const entries = snapshotOwnDataEntries(value);
  const snapshot: Record<string, string> = {};
  for (let index = 0; index < entries.length; index += 1) {
    const [name, entryValue] = entries[index]!;
    if (typeof entryValue !== "string") throw configInvalid();
    Object.defineProperty(snapshot, name, {
      enumerable: true,
      value: entryValue,
      writable: true,
    });
  }
  return Object.freeze(snapshot);
}

function snapshotMediaLimits(value: unknown): ProviderHttpLimits {
  const limits = snapshotExactOwnDataRecord(value, [
    "connect_timeout_ms",
    "first_byte_timeout_ms",
    "idle_timeout_ms",
    "total_timeout_ms",
  ]);
  return Object.freeze({
    connect_timeout_ms: limits.connect_timeout_ms as number,
    first_byte_timeout_ms: limits.first_byte_timeout_ms as number,
    idle_timeout_ms: limits.idle_timeout_ms as number,
    total_timeout_ms: limits.total_timeout_ms as number,
  });
}

function snapshotMediaProxy(value: unknown): SafeProviderProxy | null {
  if (value === null) return null;
  const proxy = snapshotExactOwnDataRecord(value, ["origin"]);
  if (typeof proxy.origin !== "string") throw configInvalid();
  return Object.freeze({ origin: proxy.origin }) as SafeProviderProxy;
}

function snapshotMediaCredential(value: unknown): CredentialRequest {
  const credential = snapshotExactOwnDataRecord(
    value,
    ["credential_ref", "placements", "purpose"],
  );
  const placementValues = snapshotExactOwnDataArray(credential.placements);
  const placements: CredentialRequest["placements"][number][] = [];
  for (let index = 0; index < placementValues.length; index += 1) {
    const placement = snapshotExactOwnDataRecord(
      placementValues[index],
      ["kind"],
      ["field"],
    );
    if (placement.kind === "bearer" || placement.kind === "kling-jwt-hs256") {
      if (placement.field !== undefined) throw configInvalid();
      placements.push(Object.freeze({ kind: placement.kind }));
      continue;
    }
    if (
      (placement.kind !== "json-string" && placement.kind !== "multipart-string") ||
      placement.field !== "apiKey"
    ) {
      throw configInvalid();
    }
    placements.push(Object.freeze({ field: "apiKey", kind: placement.kind }));
  }
  const purpose = snapshotExactOwnDataRecord(credential.purpose, [
    "authorization",
    "kind",
    "profile_id",
    "provider_id",
  ]);
  if (
    typeof credential.credential_ref !== "string" ||
    !/^credential_[a-z0-9]{26}$/u.test(credential.credential_ref) ||
    purpose.authorization !== "bearer" ||
    purpose.kind !== "provider-http" ||
    typeof purpose.profile_id !== "string" ||
    !/^provider_profile_[a-z0-9]{26}$/u.test(purpose.profile_id) ||
    typeof purpose.provider_id !== "string" ||
    purpose.provider_id.length === 0
  ) {
    throw configInvalid();
  }
  return Object.freeze({
    credential_ref: credential.credential_ref as CredentialRequest["credential_ref"],
    placements: Object.freeze(placements),
    purpose: Object.freeze({
      authorization: purpose.authorization as "bearer",
      kind: purpose.kind as "provider-http",
      profile_id: purpose.profile_id as CredentialRequest["purpose"]["profile_id"],
      provider_id: purpose.provider_id as string,
    }),
  });
}

function snapshotStrictMediaJson(value: unknown): StrictJsonRecord {
  const state = { values: 0 };
  return cloneStrictMediaRecord(value, state, 0);
}

function cloneStrictMediaRecord(
  value: unknown,
  state: { values: number },
  depth: number,
): StrictJsonRecord {
  if (depth > 128) throw configInvalid();
  const entries = snapshotOwnDataEntries(value);
  const snapshot: Record<string, StrictJsonValue> = {};
  for (let index = 0; index < entries.length; index += 1) {
    const [name, entryValue] = entries[index]!;
    Object.defineProperty(snapshot, name, {
      enumerable: true,
      value: cloneStrictMediaValue(entryValue, state, depth + 1),
      writable: true,
    });
  }
  return Object.freeze(snapshot) as StrictJsonRecord;
}

function cloneStrictMediaValue(
  value: unknown,
  state: { values: number },
  depth: number,
): StrictJsonValue {
  state.values += 1;
  if (state.values > MAX_MEDIA_JSON_VALUES || depth > 128) throw configInvalid();
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return value as StrictJsonValue;
  }
  if (Array.isArray(value)) {
    const values = snapshotExactOwnDataArray(value);
    const snapshot: StrictJsonValue[] = [];
    for (let index = 0; index < values.length; index += 1) {
      snapshot.push(cloneStrictMediaValue(values[index], state, depth + 1));
    }
    return Object.freeze(snapshot);
  }
  return cloneStrictMediaRecord(value, state, depth);
}

function encodeMediaMultipart(
  multipart: SnapshotMultipart,
  signal: AbortSignal,
): PreparedProviderHttpRequestBody {
  return Object.freeze({
    body: streamMultipart(multipart, signal),
    headers: Object.freeze({
      "content-length": String(multipart.contentLength),
      "content-type": `multipart/form-data; boundary=${multipart.boundary}`,
    }),
  });
}

async function* streamMultipart(
  multipart: SnapshotMultipart,
  signal: AbortSignal,
): AsyncIterable<Uint8Array> {
  for (const field of multipart.fields) {
    throwIfMediaStopped(signal);
    yield field;
  }
  for (const file of multipart.files) {
    throwIfMediaStopped(signal);
    yield file.header;
    yield* streamGrant(file.state, signal);
    throwIfMediaStopped(signal);
    yield CRLF;
  }
  throwIfMediaStopped(signal);
  yield multipart.closing;
}

const CRLF = new TextEncoder().encode("\r\n");

async function* streamGrant(
  state: DirectMediaUploadGrantState,
  signal: AbortSignal,
): AsyncIterable<Uint8Array> {
  let iterator: AsyncIterator<Uint8Array> | undefined;
  let iteratorReturn: AsyncIterator<Uint8Array>["return"];
  let completed = false;
  let bytes = 0;
  try {
    throwIfMediaStopped(signal);
    const iterable = state.open(signal);
    if (iterable === null || typeof iterable !== "object") throw configInvalid();
    iterator = iterable[Symbol.asyncIterator]();
    if (iterator === null || typeof iterator !== "object" || typeof iterator.next !== "function") {
      throw configInvalid();
    }
    const iteratorNext = iterator.next;
    iteratorReturn = iterator.return;
    for (;;) {
      throwIfMediaStopped(signal);
      const next = await nextWithMediaSignal(iterator, iteratorNext, signal);
      throwIfMediaStopped(signal);
      if (next.done) {
        completed = true;
        break;
      }
      if (!(next.value instanceof Uint8Array)) throw configInvalid();
      bytes = checkedAdd(bytes, next.value.byteLength, state.byteLength);
      yield next.value;
    }
    if (bytes !== state.byteLength) throw configInvalid();
  } finally {
    if (!completed && iterator !== undefined && iteratorReturn !== undefined) {
      try {
        const returned = reflectApply(iteratorReturn, iterator, []);
        void Promise.resolve(returned).then(
          () => undefined,
          () => undefined,
        );
      } catch {
        // The primary transport failure remains normalized and secret-free.
      }
    }
  }
}

async function nextWithMediaSignal(
  iterator: AsyncIterator<Uint8Array>,
  next: AsyncIterator<Uint8Array>["next"],
  signal: AbortSignal,
): Promise<IteratorResult<Uint8Array>> {
  let onAbort: (() => void) | undefined;
  const operation = Promise.resolve().then(() => reflectApply(next, iterator, []));
  void operation.then(
    () => undefined,
    () => undefined,
  );
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(configInvalid());
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    throwIfMediaStopped(signal);
    return await Promise.race([operation, aborted]);
  } finally {
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
  }
}

function snapshotMultipart(
  input: unknown,
  grants: WeakMap<object, DirectMediaUploadGrantState>,
  openAiImageEdit: boolean,
  regionalUpload: boolean,
): SnapshotMultipart {
  const multipart = snapshotExactOwnDataRecord(input, ["fields", "files"]);
  const filesInput = snapshotExactOwnDataArray(multipart.files);
  if (filesInput.length < 1 || filesInput.length > MAX_PROVIDER_MEDIA_FILES) {
    throw configInvalid();
  }
  if (regionalUpload && filesInput.length !== 1) throw configInvalid();
  const totalLimit = regionalUpload ? happyWanLocalMedia.video.maxBytes : MAX_PROVIDER_MEDIA_TOTAL_BYTES;
  const bodyLimit = regionalUpload ? totalLimit + 1024 * 1024 : MAX_PROVIDER_MEDIA_MULTIPART_BODY_BYTES;
  const rawFieldEntries = snapshotOwnDataEntries(multipart.fields);
  const fieldEntries: Array<[string, string]> = [];
  for (let index = 0; index < rawFieldEntries.length; index += 1) {
    const [name, value] = rawFieldEntries[index]!;
    if (
      !SAFE_PART_NAME.test(name) ||
      typeof value !== "string" ||
      (openAiImageEdit && name === "prompt"
        ? !isValidOpenAiImageEditMultipartPrompt(value)
        : value.length > MAX_MEDIA_FIELD_VALUE_LENGTH || /[\u0000-\u001f\u007f]/u.test(value))
    ) {
      throw configInvalid();
    }
    fieldEntries.push([name, value]);
  }
  if (fieldEntries.length > MAX_MEDIA_FIELDS) throw configInvalid();

  let imageBytes = 0;
  let totalBytes = 0;
  const seenGrants: object[] = [];
  const rawFiles: Array<{
    readonly field: string;
    readonly state: DirectMediaUploadGrantState;
  }> = [];
  for (let index = 0; index < filesInput.length; index += 1) {
    const file = snapshotExactOwnDataRecord(filesInput[index], ["field", "grant"]);
    const field = file.field;
    const grantValue = file.grant;
    if (typeof field !== "string" || grantValue === null || typeof grantValue !== "object") {
      throw configInvalid();
    }
    const state = reflectApply(weakMapGet, grants, [grantValue]) as
      | DirectMediaUploadGrantState
      | undefined;
    if (state === undefined) throw configInvalid();
    if (
      !SAFE_PART_NAME.test(field) &&
      !(field === "image[]" && state.kind === "image")
    ) throw configInvalid();
    for (let seenIndex = 0; seenIndex < seenGrants.length; seenIndex += 1) {
      if (seenGrants[seenIndex] === grantValue) throw configInvalid();
    }
    seenGrants.push(grantValue);
    if (regionalUpload) {
      const policy = happyWanLocalMedia[state.kind];
      if (field !== "file" || state.byteLength > policy.maxBytes || !(policy.mediaTypes as readonly string[]).includes(state.contentType)) throw configInvalid();
    } else assertPerKindLimit(state);
    totalBytes = checkedAdd(totalBytes, state.byteLength, totalLimit);
    if (state.kind === "image") {
      imageBytes = checkedAdd(imageBytes, state.byteLength, MAX_PROVIDER_MEDIA_IMAGE_TOTAL_BYTES);
    }
    rawFiles.push(Object.freeze({ field, state }));
  }
  const boundary = multipartBoundary(rawFiles);
  for (let index = 0; index < fieldEntries.length; index += 1) {
    if (fieldEntries[index]![1].includes(boundary)) throw configInvalid();
  }

  let contentLength = 0;
  sortFieldEntries(fieldEntries);
  const fields: Uint8Array[] = [];
  for (let index = 0; index < fieldEntries.length; index += 1) {
    const [name, value] = fieldEntries[index]!;
    const bytes = new TextEncoder().encode(
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${name}"\r\n\r\n` +
      `${value}\r\n`,
    );
    contentLength = checkedAdd(contentLength, bytes.byteLength, bodyLimit);
    fields.push(bytes);
  }
  const files: SnapshotMultipartFile[] = [];
  for (let index = 0; index < rawFiles.length; index += 1) {
    const { field, state } = rawFiles[index]!;
    const header = new TextEncoder().encode(
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${field}"; filename="${state.filename}"\r\n` +
      `Content-Type: ${state.contentType}\r\n\r\n`,
    );
    contentLength = checkedAdd(contentLength, header.byteLength, bodyLimit);
    contentLength = checkedAdd(contentLength, state.byteLength, bodyLimit);
    contentLength = checkedAdd(contentLength, CRLF.byteLength, bodyLimit);
    files.push(Object.freeze({ header, state }));
  }
  const closing = new TextEncoder().encode(`--${boundary}--\r\n`);
  contentLength = checkedAdd(contentLength, closing.byteLength, bodyLimit);
  return Object.freeze({
    boundary,
    closing,
    contentLength,
    fields: Object.freeze(fields),
    files: Object.freeze(files),
  });
}

function sortFieldEntries(entries: Array<[string, string]>): void {
  for (let index = 1; index < entries.length; index += 1) {
    const current = entries[index]!;
    let insertion = index;
    while (insertion > 0 && entries[insertion - 1]![0] > current[0]) {
      entries[insertion] = entries[insertion - 1]!;
      insertion -= 1;
    }
    entries[insertion] = current;
  }
}

function multipartBoundary(
  files: readonly { readonly field: string; readonly state: DirectMediaUploadGrantState }[],
): string {
  const hash = createHash("sha256").update("onepix-provider-media-multipart-v1\0", "utf8");
  for (const { field, state } of files) {
    hash.update(state.nonce);
    hash.update(JSON.stringify([field, state.filename, state.contentType, state.byteLength]), "utf8");
  }
  return `onepix-media-${hash.digest("hex").slice(0, 48)}`;
}

function assertPerKindLimit(state: DirectMediaUploadGrantState): void {
  const maxBytes = state.kind === "image"
    ? MAX_PROVIDER_MEDIA_IMAGE_BYTES
    : state.kind === "audio"
      ? MAX_PROVIDER_MEDIA_AUDIO_BYTES
      : MAX_PROVIDER_MEDIA_VIDEO_BYTES;
  if (state.byteLength > maxBytes || !isSupportedMime(state.kind, state.contentType)) {
    throw configInvalid();
  }
}

function assertDataUrls(value: StrictJsonValue, maxDecodedBytes: number): number {
  const stack: StrictJsonValue[] = [value];
  let count = 0;
  let values = 0;
  while (stack.length > 0) {
    const current = stack.pop()!;
    values += 1;
    if (values > MAX_MEDIA_JSON_VALUES) throw configInvalid();
    if (typeof current === "string") {
      if (current.startsWith("data:")) {
        assertDataUrl(current, maxDecodedBytes);
        count += 1;
      }
      continue;
    }
    if (Array.isArray(current)) {
      for (let index = 0; index < current.length; index += 1) {
        stack.push(current[index]!);
      }
      continue;
    }
    if (current !== null && typeof current === "object") {
      const entries = snapshotOwnDataEntries(current);
      for (let index = 0; index < entries.length; index += 1) {
        stack.push(entries[index]![1] as StrictJsonValue);
      }
    }
  }
  return count;
}

function assertDataUrl(value: string, maxDecodedBytes: number): void {
  const match = /^data:([a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*);base64,([A-Za-z0-9+/]*={0,2})$/u.exec(value);
  if (match === null) throw configInvalid();
  const contentType = match[1]!;
  const payload = match[2]!;
  if (!isSupportedMediaMime(contentType) || payload.length === 0 || payload.length % 4 !== 0) {
    throw configInvalid();
  }
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  if (payload.slice(0, -padding || undefined).includes("=")) throw configInvalid();
  if (!hasCanonicalBase64PaddingBits(payload, padding)) throw configInvalid();
  const decodedBytes = (payload.length / 4) * 3 - padding;
  if (!Number.isSafeInteger(decodedBytes) || decodedBytes > maxDecodedBytes) throw configInvalid();
}

function mediaLimitsFor(options: object): MediaLimits {
  const override = readProviderMediaHttpTransportTestLimits(options);
  const maxDataUrlDecodedBytes = boundedTestLimit(
    override?.max_data_url_decoded_bytes,
    MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES,
  );
  const maxJsonBodyBytes = boundedTestLimit(
    override?.max_json_body_bytes,
    MAX_PROVIDER_MEDIA_JSON_BODY_BYTES,
  );
  return Object.freeze({ maxDataUrlDecodedBytes, maxJsonBodyBytes });
}

function boundedTestLimit(value: number | undefined, productionLimit: number): number {
  if (value === undefined) return productionLimit;
  if (!Number.isSafeInteger(value) || value <= 0) throw configInvalid();
  return Math.min(value, productionLimit);
}

function isSupportedMime(kind: DirectMediaUploadKind, contentType: string): boolean {
  return MIME_BY_KIND[kind]?.has(contentType) ?? false;
}

function isSupportedMediaMime(contentType: string): boolean {
  return Object.values(MIME_BY_KIND).some((types) => types.has(contentType));
}

function hasHeader(headers: Readonly<Record<string, string>>, expected: string): boolean {
  const entries = snapshotOwnDataEntries(headers);
  for (let index = 0; index < entries.length; index += 1) {
    if (entries[index]![0].toLowerCase() === expected) return true;
  }
  return false;
}

function checkedAdd(total: number, addition: number, max: number): number {
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(addition) || addition < 0 || total > max - addition) {
    throw configInvalid();
  }
  return total + addition;
}

function throwIfMediaStopped(signal: AbortSignal): void {
  if (signal.aborted) throw configInvalid();
}

function hasCanonicalBase64PaddingBits(payload: string, padding: number): boolean {
  if (padding === 0) return true;
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const significantCharacter = payload[payload.length - padding - 1];
  if (significantCharacter === undefined) return false;
  const value = alphabet.indexOf(significantCharacter);
  if (value < 0) return false;
  return padding === 2 ? (value & 0x0f) === 0 : (value & 0x03) === 0;
}
