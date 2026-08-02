import { isProxy as nodeIsProxy } from "node:util/types";

import { snapshotExactOwnDataRecord } from "../node/untrusted-snapshot.js";

const klingMediaSubmissionGrantBrand = Symbol("klingMediaSubmissionGrant");
const NativeWeakMap = WeakMap;
const reflectApply = Reflect.apply;
const weakMapGet = WeakMap.prototype.get;
const weakMapSet = WeakMap.prototype.set;
const isProxy = nodeIsProxy;
const MAX_KLING_IMAGE_BYTES = 10 * 1024 * 1024;

export interface KlingMediaSubmissionGrant {
  readonly [klingMediaSubmissionGrantBrand]: true;
}

export interface KlingMediaSubmissionGrantInput {
  readonly adapter_id: string;
  readonly adapter_version: string;
  readonly credential_ref: string;
  readonly model_id: string;
  readonly model_version: string;
  readonly origin: string;
  readonly profile_id: string;
  readonly protocol: string;
  readonly protocol_digest: string;
  readonly provider_id: string;
}

export interface KlingMediaSubmissionAuthorization {
  readonly credential_ref: string;
  readonly model_id: string;
  readonly origin: string;
  readonly path: string;
  readonly profile_id: string;
  readonly provider_id: string;
}

interface KlingMediaSubmissionGrantState extends KlingMediaSubmissionAuthorization {
  readonly modelVersion: string;
  readonly protocol: string;
  readonly protocolDigest: string;
}

const grants = new NativeWeakMap<object, KlingMediaSubmissionGrantState>();

export function issueKlingMediaSubmissionGrant(
  input: KlingMediaSubmissionGrantInput,
): KlingMediaSubmissionGrant {
  const values = snapshotExactOwnDataRecord(input, [
    "adapter_id",
    "adapter_version",
    "credential_ref",
    "model_id",
    "model_version",
    "origin",
    "profile_id",
    "protocol",
    "protocol_digest",
    "provider_id",
  ]);
  const expectedProtocol = protocolFor(values.model_id);
  if (
    values.adapter_id !== "kling-video" ||
    values.adapter_version !== "1.0.0" ||
    typeof values.credential_ref !== "string" ||
    !/^credential_[a-z0-9]{26}$/u.test(values.credential_ref) ||
    typeof values.model_id !== "string" ||
    values.model_version !== "2026-01-01" ||
    typeof values.origin !== "string" ||
    !isCanonicalHttpsOrigin(values.origin) ||
    typeof values.profile_id !== "string" ||
    !/^provider_profile_[a-z0-9]{26}$/u.test(values.profile_id) ||
    values.protocol !== expectedProtocol ||
    typeof values.protocol_digest !== "string" ||
    !/^[a-f0-9]{64}$/u.test(values.protocol_digest) ||
    values.provider_id !== "kling"
  ) {
    throw new TypeError("Kling media submission grant input is invalid");
  }
  const state = Object.freeze({
    credential_ref: values.credential_ref,
    model_id: values.model_id,
    modelVersion: values.model_version,
    origin: values.origin,
    path: "/v1/videos/image2video",
    profile_id: values.profile_id,
    protocol: values.protocol,
    protocolDigest: values.protocol_digest,
    provider_id: values.provider_id,
  }) as KlingMediaSubmissionGrantState;
  const grant = Object.freeze({
    [klingMediaSubmissionGrantBrand]: true as const,
  });
  reflectApply(weakMapSet, grants, [grant, state]);
  return grant;
}

export function isAuthorizedKlingMediaSubmission(
  grant: unknown,
  authorization: KlingMediaSubmissionAuthorization,
): grant is KlingMediaSubmissionGrant {
  if (grant === null || typeof grant !== "object" || isProxy(grant)) return false;
  const state = reflectApply(weakMapGet, grants, [grant]) as
    | KlingMediaSubmissionGrantState
    | undefined;
  return state !== undefined &&
    state.credential_ref === authorization.credential_ref &&
    state.model_id === authorization.model_id &&
    state.origin === authorization.origin &&
    state.path === authorization.path &&
    state.profile_id === authorization.profile_id &&
    state.provider_id === authorization.provider_id;
}

export function assertCanonicalKlingJpegBase64(value: string): void {
  if (value.length < 8 || value.length % 4 !== 0) throw new TypeError();
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const decodedBytes = (value.length / 4) * 3 - padding;
  if (
    !Number.isSafeInteger(decodedBytes) ||
    decodedBytes < 4 ||
    decodedBytes > MAX_KLING_IMAGE_BYTES
  ) {
    throw new TypeError();
  }
  const payloadLength = value.length - padding;
  for (let index = 0; index < payloadLength; index += 1) {
    if (base64Value(value[index]) < 0) throw new TypeError();
  }
  for (let index = payloadLength; index < value.length; index += 1) {
    if (value[index] !== "=") throw new TypeError();
  }
  if (!hasCanonicalBase64PaddingBits(value, padding)) throw new TypeError();
  assertStructurallyValidJpeg(value, decodedBytes);
}

function assertStructurallyValidJpeg(
  value: string,
  decodedBytes: number,
): void {
  if (
    decodedBase64ByteAt(value, 0) !== 0xff ||
    decodedBase64ByteAt(value, 1) !== 0xd8
  ) {
    throw new TypeError();
  }
  let offset = 2;
  let frameComponents: ReadonlySet<number> | undefined;
  let sawScan = false;
  while (offset < decodedBytes) {
    const marker = jpegMarkerAt(value, offset, decodedBytes);
    if (marker.code === 0xd9) {
      if (
        frameComponents === undefined ||
        !sawScan ||
        marker.nextOffset !== decodedBytes
      ) {
        throw new TypeError();
      }
      return;
    }
    if (marker.code === 0x00 || marker.code === 0xd8) throw new TypeError();
    if (
      marker.code === 0x01 ||
      (marker.code >= 0xd0 && marker.code <= 0xd7)
    ) {
      offset = marker.nextOffset;
      continue;
    }
    const segmentEnd = jpegSegmentEnd(
      value,
      marker.nextOffset,
      decodedBytes,
    );
    if (isJpegStartOfFrame(marker.code)) {
      if (frameComponents !== undefined) throw new TypeError();
      frameComponents = jpegFrameComponents(
        value,
        marker.nextOffset,
        segmentEnd,
      );
    }
    if (marker.code === 0xda) {
      if (frameComponents === undefined) throw new TypeError();
      assertJpegScanHeader(
        value,
        marker.nextOffset,
        segmentEnd,
        frameComponents,
      );
      sawScan = true;
      offset = jpegScanEnd(value, segmentEnd, decodedBytes);
      continue;
    }
    offset = segmentEnd;
  }
  throw new TypeError();
}

function jpegMarkerAt(
  value: string,
  offset: number,
  decodedBytes: number,
): { readonly code: number; readonly nextOffset: number } {
  if (decodedBase64ByteAt(value, offset) !== 0xff) throw new TypeError();
  let cursor = offset + 1;
  while (
    cursor < decodedBytes &&
    decodedBase64ByteAt(value, cursor) === 0xff
  ) {
    cursor += 1;
  }
  if (cursor >= decodedBytes) throw new TypeError();
  return {
    code: decodedBase64ByteAt(value, cursor),
    nextOffset: cursor + 1,
  };
}

function jpegSegmentEnd(
  value: string,
  offset: number,
  decodedBytes: number,
): number {
  if (offset + 2 > decodedBytes) throw new TypeError();
  const length = (decodedBase64ByteAt(value, offset) << 8) |
    decodedBase64ByteAt(value, offset + 1);
  const end = offset + length;
  if (length < 2 || end > decodedBytes) throw new TypeError();
  return end;
}

function jpegFrameComponents(
  value: string,
  offset: number,
  segmentEnd: number,
): ReadonlySet<number> {
  if (segmentEnd - offset < 11) throw new TypeError();
  const precision = decodedBase64ByteAt(value, offset + 2);
  const height = decodedBase64Uint16At(value, offset + 3);
  const width = decodedBase64Uint16At(value, offset + 5);
  const componentCount = decodedBase64ByteAt(value, offset + 7);
  if (
    precision < 1 ||
    precision > 16 ||
    height === 0 ||
    width === 0 ||
    componentCount < 1 ||
    componentCount > 4 ||
    segmentEnd - offset !== 8 + (3 * componentCount)
  ) {
    throw new TypeError();
  }
  const components = new Set<number>();
  for (let index = 0; index < componentCount; index += 1) {
    const componentOffset = offset + 8 + (index * 3);
    const componentId = decodedBase64ByteAt(value, componentOffset);
    const sampling = decodedBase64ByteAt(value, componentOffset + 1);
    const horizontalSampling = sampling >>> 4;
    const verticalSampling = sampling & 0x0f;
    const quantizationTable = decodedBase64ByteAt(value, componentOffset + 2);
    if (
      components.has(componentId) ||
      horizontalSampling < 1 ||
      horizontalSampling > 4 ||
      verticalSampling < 1 ||
      verticalSampling > 4 ||
      quantizationTable > 3
    ) {
      throw new TypeError();
    }
    components.add(componentId);
  }
  return components;
}

function assertJpegScanHeader(
  value: string,
  offset: number,
  segmentEnd: number,
  frameComponents: ReadonlySet<number>,
): void {
  if (segmentEnd - offset < 8) throw new TypeError();
  const componentCount = decodedBase64ByteAt(value, offset + 2);
  if (
    componentCount < 1 ||
    componentCount > 4 ||
    componentCount > frameComponents.size ||
    segmentEnd - offset !== 6 + (2 * componentCount)
  ) {
    throw new TypeError();
  }
  const scanComponents = new Set<number>();
  for (let index = 0; index < componentCount; index += 1) {
    const componentOffset = offset + 3 + (index * 2);
    const componentId = decodedBase64ByteAt(value, componentOffset);
    const tables = decodedBase64ByteAt(value, componentOffset + 1);
    if (
      !frameComponents.has(componentId) ||
      scanComponents.has(componentId) ||
      (tables >>> 4) > 3 ||
      (tables & 0x0f) > 3
    ) {
      throw new TypeError();
    }
    scanComponents.add(componentId);
  }
}

function decodedBase64Uint16At(value: string, offset: number): number {
  return (decodedBase64ByteAt(value, offset) << 8) |
    decodedBase64ByteAt(value, offset + 1);
}

function jpegScanEnd(
  value: string,
  offset: number,
  decodedBytes: number,
): number {
  let entropyBytes = 0;
  let cursor = offset;
  while (cursor < decodedBytes) {
    if (decodedBase64ByteAt(value, cursor) !== 0xff) {
      entropyBytes += 1;
      cursor += 1;
      continue;
    }
    const markerOffset = cursor;
    cursor += 1;
    while (
      cursor < decodedBytes &&
      decodedBase64ByteAt(value, cursor) === 0xff
    ) {
      cursor += 1;
    }
    if (cursor >= decodedBytes) throw new TypeError();
    const code = decodedBase64ByteAt(value, cursor);
    if (code === 0x00) {
      entropyBytes += 1;
      cursor += 1;
      continue;
    }
    if (code >= 0xd0 && code <= 0xd7) {
      cursor += 1;
      continue;
    }
    if (entropyBytes === 0) throw new TypeError();
    return markerOffset;
  }
  throw new TypeError();
}

function isJpegStartOfFrame(code: number): boolean {
  return code >= 0xc0 && code <= 0xcf &&
    code !== 0xc4 &&
    code !== 0xc8 &&
    code !== 0xcc;
}

function decodedBase64ByteAt(value: string, byteIndex: number): number {
  const quartetOffset = Math.floor(byteIndex / 3) * 4;
  const offset = byteIndex % 3;
  const first = base64Value(value[quartetOffset]);
  const second = base64Value(value[quartetOffset + 1]);
  if (first < 0 || second < 0) throw new TypeError();
  if (offset === 0) return (first << 2) | (second >> 4);
  const third = base64Value(value[quartetOffset + 2]);
  if (third < 0) throw new TypeError();
  if (offset === 1) return ((second & 0x0f) << 4) | (third >> 2);
  const fourth = base64Value(value[quartetOffset + 3]);
  if (fourth < 0) throw new TypeError();
  return ((third & 0x03) << 6) | fourth;
}

function hasCanonicalBase64PaddingBits(value: string, padding: number): boolean {
  if (padding === 0) return true;
  const significant = base64Value(value[value.length - padding - 1]);
  if (significant < 0) return false;
  return padding === 2
    ? (significant & 0x0f) === 0
    : (significant & 0x03) === 0;
}

function base64Value(value: string | undefined): number {
  if (value === undefined || value.length !== 1) return -1;
  const code = value.charCodeAt(0);
  if (code >= 0x41 && code <= 0x5a) return code - 0x41;
  if (code >= 0x61 && code <= 0x7a) return code - 0x61 + 26;
  if (code >= 0x30 && code <= 0x39) return code - 0x30 + 52;
  if (value === "+") return 62;
  if (value === "/") return 63;
  return -1;
}

function protocolFor(value: unknown): string | undefined {
  switch (value) {
    case "kling-v3":
      return "kling-video-v3-external-id";
    case "kling-v2-6":
      return "kling-video-v2.6-task";
    case "kling-v2-5-turbo":
      return "kling-video-v2.5-turbo-task";
    default:
      return undefined;
  }
}

function isCanonicalHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      url.origin === value &&
      url.username === "" &&
      url.password === "";
  } catch {
    return false;
  }
}
