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
  if (
    decodedBase64ByteAt(value, 0) !== 0xff ||
    decodedBase64ByteAt(value, 1) !== 0xd8 ||
    decodedBase64ByteAt(value, decodedBytes - 2) !== 0xff ||
    decodedBase64ByteAt(value, decodedBytes - 1) !== 0xd9
  ) {
    throw new TypeError();
  }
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
