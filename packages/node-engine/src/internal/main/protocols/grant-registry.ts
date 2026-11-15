import { createHash, randomBytes as nodeRandomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import { isProxy } from "node:util/types";

import { taskIdSchema } from "@onepix/domain";
import { mediaLimits } from "@onepix/media";

const sha256Pattern = /^[a-f0-9]{64}$/u;
const bundleIdPattern =
  /^onepix\.[1-9][0-9]*x[1-9][0-9]*\.[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const versionPattern =
  /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*)?$/u;

export interface RenderBundleIdentity {
  readonly digest: string;
  readonly id: string;
  readonly version: string;
}

export interface RenderGrantContent {
  readonly digest: string;
  readonly mediaType: string;
  readonly size: number;
  readonly target: string;
}

export interface RenderGrantScope {
  readonly bundle: RenderBundleIdentity;
  readonly media: readonly RenderGrantContent[];
  readonly purpose: "frame" | "preview";
  readonly resources: readonly RenderGrantContent[];
  readonly taskId: string;
}

export interface RenderGrantRequestScope {
  readonly bundle: RenderBundleIdentity;
  readonly contentDigests: readonly string[];
  readonly purpose: "frame" | "preview";
  readonly taskId: string;
}

export interface ActiveRenderGrant {}

interface GrantRecord {
  active: boolean;
  readonly expiresAt: number;
  scope: RenderGrantScope | undefined;
  readonly tokenHash: string;
}

interface RegistryDependencies {
  readonly clock?: { now(): number };
  readonly hashToken?: (token: string) => string;
  readonly randomBytes?: (size: number) => Uint8Array;
}

const defaultDependencies = {
  clock: { now: () => Math.floor(performance.now()) },
  hashToken: (token: string) =>
    createHash("sha256").update(token).digest("hex"),
  randomBytes: (size: number) => nodeRandomBytes(size),
};

export class RenderGrantRegistry {
  readonly #active = new Set<GrantRecord>();
  readonly #activeHashes = new Set<string>();
  readonly #activeHandles = new WeakMap<ActiveRenderGrant, GrantRecord>();
  readonly #clock: { now(): number };
  readonly #hashToken: (token: string) => string;
  readonly #issued = new Map<string, GrantRecord>();
  #lastNow = 0;
  readonly #randomBytes: (size: number) => Uint8Array;

  constructor(dependencies: RegistryDependencies = {}) {
    this.#clock = dependencies.clock ?? defaultDependencies.clock;
    this.#hashToken = dependencies.hashToken ?? defaultDependencies.hashToken;
    this.#randomBytes =
      dependencies.randomBytes ?? defaultDependencies.randomBytes;
  }

  issue(scope: RenderGrantScope, ttlMs: number): string {
    if (
      !Number.isSafeInteger(ttlMs) ||
      ttlMs <= 0 ||
      ttlMs > mediaLimits.maxRenderTimeoutMs
    ) {
      throw invalidGrant();
    }
    const snapshot = snapshotScope(scope);
    const bytes = this.#randomBytes(32);
    if (
      !(bytes instanceof Uint8Array) ||
      bytes.byteLength !== 32 ||
      bytes.buffer instanceof SharedArrayBuffer
    ) {
      throw invalidGrant();
    }
    const token = Buffer.from(bytes).toString("base64url");
    const tokenHash = this.#hash(token);
    this.#cleanupExpired();
    if (this.#issued.has(tokenHash) || this.#activeHashes.has(tokenHash)) {
      throw invalidGrant();
    }
    const now = this.#now();
    if (now > Number.MAX_SAFE_INTEGER - ttlMs) {
      throw invalidGrant();
    }
    const expiresAt = now + ttlMs;
    if (
      !Number.isSafeInteger(expiresAt) ||
      expiresAt - now !== ttlMs
    ) {
      throw invalidGrant();
    }
    this.#issued.set(tokenHash, {
      active: false,
      expiresAt,
      scope: snapshot,
      tokenHash,
    });
    return token;
  }

  consume(
    token: string,
    expectedScope: RenderGrantScope,
  ): ActiveRenderGrant | undefined {
    if (!isToken(token)) {
      return undefined;
    }
    let expected: RenderGrantScope;
    try {
      expected = snapshotScope(expectedScope);
    } catch {
      return undefined;
    }
    const tokenHash = this.#hash(token);
    const record = this.#issued.get(tokenHash);
    if (record === undefined) {
      this.#cleanupExpired();
      return undefined;
    }
    const now = this.#now();
    if (now >= record.expiresAt) {
      this.#issued.delete(tokenHash);
      clearRecord(record);
      return undefined;
    }
    if (record.scope === undefined || !sameScope(record.scope, expected)) {
      return undefined;
    }

    this.#issued.delete(tokenHash);
    record.active = true;
    this.#active.add(record);
    this.#activeHashes.add(record.tokenHash);
    const handle = Object.freeze({}) as ActiveRenderGrant;
    this.#activeHandles.set(handle, record);
    return handle;
  }

  hasIssued(token: string): boolean {
    if (!isToken(token)) {
      return false;
    }
    const tokenHash = this.#hash(token);
    const record = this.#issued.get(tokenHash);
    if (record === undefined) {
      this.#cleanupExpired();
      return false;
    }
    if (this.#now() >= record.expiresAt) {
      this.#issued.delete(tokenHash);
      clearRecord(record);
      return false;
    }
    return true;
  }

  bundleFor(grant: ActiveRenderGrant): RenderBundleIdentity | undefined {
    const record = this.#getActive(grant);
    return record?.scope?.bundle;
  }

  matchesRequestScope(
    grant: ActiveRenderGrant,
    expectedScope: RenderGrantRequestScope,
  ): boolean {
    const record = this.#getActive(grant);
    if (record?.scope === undefined) {
      return false;
    }
    let expected: RenderGrantRequestScope;
    try {
      expected = snapshotRequestScope(expectedScope);
    } catch {
      return false;
    }
    const actualDigests = [
      ...record.scope.resources.map(({ digest }) => digest),
      ...record.scope.media.map(({ digest }) => digest),
    ].sort();
    return (
      record.scope.taskId === expected.taskId &&
      record.scope.purpose === expected.purpose &&
      sameBundle(record.scope.bundle, expected.bundle) &&
      sameDigests(actualDigests, expected.contentDigests)
    );
  }

  contentProtocolFor(
    grant: ActiveRenderGrant,
    digest: string,
  ): "media" | "resource" | undefined {
    if (this.#findContent(grant, "resource", digest) !== undefined) {
      return "resource";
    }
    return this.#findContent(grant, "media", digest) === undefined
      ? undefined
      : "media";
  }

  hasContent(
    grant: ActiveRenderGrant,
    protocol: "media" | "resource",
    digest: string,
  ): boolean {
    return this.#findContent(grant, protocol, digest) !== undefined;
  }

  withContent<T>(
    grant: ActiveRenderGrant,
    protocol: "media" | "resource",
    digest: string,
    use: (
      target: string,
      mediaType: string,
      size: number,
      maxBytes: number,
      taskId: string,
    ) => T,
  ): T | undefined {
    const record = this.#getActive(grant);
    const content = record === undefined
      ? undefined
      : this.#findContent(grant, protocol, digest);
    return content === undefined || record?.scope === undefined
      ? undefined
      : use(
          content.target,
          content.mediaType,
          content.size,
          protocol === "resource"
            ? mediaLimits.templateAssetBytes
            : mediaLimits.downloadBytes,
          record.scope.taskId,
        );
  }

  revoke(grant: ActiveRenderGrant | string): void {
    if (typeof grant === "string") {
      if (!isToken(grant)) {
        return;
      }
      const tokenHash = this.#hash(grant);
      const record = this.#issued.get(tokenHash);
      if (record !== undefined) {
        this.#issued.delete(tokenHash);
        clearRecord(record);
      }
      return;
    }
    const record = this.#activeHandles.get(grant);
    if (record === undefined) {
      return;
    }
    this.#activeHandles.delete(grant);
    this.#active.delete(record);
    this.#activeHashes.delete(record.tokenHash);
    clearRecord(record);
  }

  #findContent(
    grant: ActiveRenderGrant,
    protocol: "media" | "resource",
    digest: string,
  ): RenderGrantContent | undefined {
    if (!sha256Pattern.test(digest)) {
      return undefined;
    }
    const record = this.#getActive(grant);
    const contents =
      protocol === "media" ? record?.scope?.media : record?.scope?.resources;
    return contents?.find((content) => content.digest === digest);
  }

  #getActive(grant: ActiveRenderGrant): GrantRecord | undefined {
    if (
      grant === null ||
      typeof grant !== "object" ||
      isProxy(grant)
    ) {
      return undefined;
    }
    const record = this.#activeHandles.get(grant);
    if (record === undefined || !record.active) {
      return undefined;
    }
    if (this.#now() >= record.expiresAt) {
      this.#activeHandles.delete(grant);
      this.#active.delete(record);
      this.#activeHashes.delete(record.tokenHash);
      clearRecord(record);
      return undefined;
    }
    return record;
  }

  #cleanupExpired(): void {
    const now = this.#now();
    for (const [hash, record] of this.#issued) {
      if (now >= record.expiresAt) {
        this.#issued.delete(hash);
        clearRecord(record);
      }
    }
    for (const record of this.#active) {
      if (now >= record.expiresAt) {
        this.#active.delete(record);
        this.#activeHashes.delete(record.tokenHash);
        clearRecord(record);
      }
    }
  }

  #hash(token: string): string {
    const hash = this.#hashToken(token);
    if (typeof hash !== "string" || !sha256Pattern.test(hash)) {
      throw invalidGrant();
    }
    return hash;
  }

  #now(): number {
    const current = this.#clock.now();
    if (!Number.isSafeInteger(current) || current < 0) {
      throw invalidGrant();
    }
    this.#lastNow = Math.max(this.#lastNow, current);
    return this.#lastNow;
  }
}

function snapshotScope(value: unknown): RenderGrantScope {
  const scope = dataObject(value, [
    "bundle",
    "media",
    "purpose",
    "resources",
    "taskId",
  ]);
  const bundle = dataObject(scope.bundle, ["digest", "id", "version"]);
  if (
    typeof bundle.digest !== "string" ||
    !sha256Pattern.test(bundle.digest) ||
    typeof bundle.id !== "string" ||
    !bundleIdPattern.test(bundle.id) ||
    typeof bundle.version !== "string" ||
    !versionPattern.test(bundle.version) ||
    (scope.purpose !== "frame" && scope.purpose !== "preview") ||
    typeof scope.taskId !== "string" ||
    !taskIdSchema.safeParse(scope.taskId).success
  ) {
    throw invalidGrant();
  }
  const resources = snapshotContents(
    scope.resources,
    mediaLimits.templateAssetBytes,
    mediaLimits.templateBundleBytes,
  );
  const media = snapshotContents(
    scope.media,
    mediaLimits.downloadBytes,
    mediaLimits.downloadBytes,
  );
  const resourceDigests = new Set(
    resources.contents.map(({ digest }) => digest),
  );
  if (media.contents.some(({ digest }) => resourceDigests.has(digest))) {
    throw invalidGrant();
  }
  if (media.totalBytes > mediaLimits.downloadBytes - resources.totalBytes) {
    throw invalidGrant();
  }
  return Object.freeze({
    bundle: Object.freeze({
      digest: bundle.digest,
      id: bundle.id,
      version: bundle.version,
    }),
    media: media.contents,
    purpose: scope.purpose,
    resources: resources.contents,
    taskId: scope.taskId,
  });
}

function snapshotRequestScope(value: unknown): RenderGrantRequestScope {
  const scope = dataObject(value, [
    "bundle",
    "contentDigests",
    "purpose",
    "taskId",
  ]);
  const bundle = dataObject(scope.bundle, ["digest", "id", "version"]);
  if (
    typeof bundle.digest !== "string" ||
    !sha256Pattern.test(bundle.digest) ||
    typeof bundle.id !== "string" ||
    !bundleIdPattern.test(bundle.id) ||
    typeof bundle.version !== "string" ||
    !versionPattern.test(bundle.version) ||
    (scope.purpose !== "frame" && scope.purpose !== "preview") ||
    typeof scope.taskId !== "string" ||
    !taskIdSchema.safeParse(scope.taskId).success
  ) {
    throw invalidGrant();
  }
  return Object.freeze({
    bundle: Object.freeze({
      digest: bundle.digest,
      id: bundle.id,
      version: bundle.version,
    }),
    contentDigests: snapshotDigests(scope.contentDigests),
    purpose: scope.purpose,
    taskId: scope.taskId,
  });
}

function snapshotDigests(value: unknown): readonly string[] {
  if (
    !Array.isArray(value) ||
    isProxy(value) ||
    Object.getPrototypeOf(value) !== Array.prototype
  ) {
    throw invalidGrant();
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const ownKeys = Reflect.ownKeys(descriptors);
  if (
    ownKeys.length !== value.length + 1 ||
    ownKeys.some((key) => typeof key !== "string")
  ) {
    throw invalidGrant();
  }
  const digests: string[] = [];
  const unique = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = descriptors[String(index)];
    const digest =
      descriptor !== undefined && "value" in descriptor
        ? descriptor.value
        : undefined;
    if (
      typeof digest !== "string" ||
      !sha256Pattern.test(digest) ||
      unique.has(digest)
    ) {
      throw invalidGrant();
    }
    unique.add(digest);
    digests.push(digest);
  }
  return Object.freeze(digests.sort());
}

interface ContentSnapshot {
  readonly contents: readonly RenderGrantContent[];
  readonly totalBytes: number;
}

function snapshotContents(
  value: unknown,
  itemMaxBytes: number,
  totalMaxBytes: number,
): ContentSnapshot {
  if (
    !Array.isArray(value) ||
    isProxy(value) ||
    Object.getPrototypeOf(value) !== Array.prototype
  ) {
    throw invalidGrant();
  }
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const ownKeys = Reflect.ownKeys(descriptors);
  if (
    lengthDescriptor === undefined ||
    !("value" in lengthDescriptor) ||
    lengthDescriptor.value !== value.length ||
    ownKeys.length !== value.length + 1 ||
    ownKeys.some((key) => typeof key !== "string")
  ) {
    throw invalidGrant();
  }
  const contents: RenderGrantContent[] = [];
  const declaredDigests = new Set<string>();
  let totalBytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = descriptors[String(index)];
    if (descriptor === undefined || !("value" in descriptor)) {
      throw invalidGrant();
    }
    const content = dataObject(descriptor.value, [
      "digest",
      "mediaType",
      "size",
      "target",
    ]);
    if (
      typeof content.digest !== "string" ||
      !sha256Pattern.test(content.digest) ||
      typeof content.mediaType !== "string" ||
      content.mediaType.length === 0 ||
      /[\r\n]/u.test(content.mediaType) ||
      typeof content.size !== "number" ||
      !Number.isSafeInteger(content.size) ||
      content.size < 0 ||
      content.size > itemMaxBytes ||
      content.size > totalMaxBytes - totalBytes ||
      typeof content.target !== "string" ||
      content.target.length === 0 ||
      content.target.includes("\0")
    ) {
      throw invalidGrant();
    }
    if (declaredDigests.has(content.digest)) {
      throw invalidGrant();
    }
    declaredDigests.add(content.digest);
    totalBytes += content.size;
    contents.push(Object.freeze({
      digest: content.digest,
      mediaType: content.mediaType,
      size: content.size,
      target: content.target,
    }));
  }
  contents.sort((left, right) =>
    left.digest < right.digest ? -1 : left.digest > right.digest ? 1 : 0,
  );
  return {
    contents: Object.freeze(contents),
    totalBytes,
  };
}

function dataObject(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    isProxy(value)
  ) {
    throw invalidGrant();
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw invalidGrant();
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const ownKeys = Reflect.ownKeys(descriptors);
  if (
    ownKeys.length !== keys.length ||
    ownKeys.some((key) => typeof key !== "string" || !keys.includes(key)) ||
    keys.some((key) => {
      const descriptor = descriptors[key];
      return descriptor === undefined || !("value" in descriptor);
    })
  ) {
    throw invalidGrant();
  }
  return Object.fromEntries(
    keys.map((key) => [key, descriptors[key]!.value]),
  );
}

function sameScope(left: RenderGrantScope, right: RenderGrantScope): boolean {
  return (
    left.taskId === right.taskId &&
    left.purpose === right.purpose &&
    sameBundle(left.bundle, right.bundle) &&
    sameContents(left.resources, right.resources) &&
    sameContents(left.media, right.media)
  );
}

function sameBundle(
  left: RenderBundleIdentity,
  right: RenderBundleIdentity,
): boolean {
  return (
    left.id === right.id &&
    left.version === right.version &&
    left.digest === right.digest
  );
}

function sameDigests(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length &&
    left.every((digest, index) => digest === right[index])
  );
}

function sameContents(
  left: readonly RenderGrantContent[],
  right: readonly RenderGrantContent[],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (content, index) =>
        content.digest === right[index]?.digest &&
        content.mediaType === right[index]?.mediaType &&
        content.size === right[index]?.size &&
        content.target === right[index]?.target,
    )
  );
}

function isToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/u.test(value);
}

function clearRecord(record: GrantRecord): void {
  record.active = false;
  record.scope = undefined;
}

function invalidGrant(): Error {
  return new TypeError("Invalid render grant");
}
