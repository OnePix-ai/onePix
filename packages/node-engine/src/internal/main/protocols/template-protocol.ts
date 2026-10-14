import { createHash } from "node:crypto";
import { isProxy } from "node:util/types";

import type { ProtocolHandler } from "../protocols.js";

import type {
  ActiveRenderGrant,
  RenderBundleIdentity,
  RenderGrantRegistry,
} from "./grant-registry.js";
import {
  copySnapshot,
  isReadMethod,
  parseScopedProtocolUrl,
  prepareBytesResponse,
  preparedBytesResponse,
  protocolResponse,
} from "./render-protocol.js";

interface VerifiedTemplateFile {
  readonly mediaType: string;
  readonly path: string;
  readBytes(): Uint8Array;
  readonly sha256: string;
  readonly size: number;
}

interface VerifiedTemplateBundle {
  readonly files: readonly VerifiedTemplateFile[];
  readonly manifest: RenderBundleIdentity;
}

export interface VerifiedTemplateBundleLoader {
  load(
    bundleId: string,
    version: string,
    digest: string,
  ): Promise<VerifiedTemplateBundle>;
}

interface TemplateProtocolDependencies {
  readonly grant: ActiveRenderGrant;
  readonly registry: RenderGrantRegistry;
  readonly templateLoader?: VerifiedTemplateBundleLoader;
}

interface TemplateFileSnapshot {
  readonly mediaType: string;
  readonly owner: object;
  readonly path: string;
  readonly readBytes: () => Uint8Array;
  readonly sha256: string;
  readonly size: number;
}

interface TemplateBundleSnapshot {
  readonly files: readonly TemplateFileSnapshot[];
  readonly identity: Readonly<RenderBundleIdentity>;
}

export function createTemplateProtocolHandler(
  dependencies: TemplateProtocolDependencies,
): ProtocolHandler {
  return async (request) => {
    if (!isReadMethod(request)) {
      return protocolResponse(405);
    }
    const parsed = parseScopedProtocolUrl(
      request.url,
      "onepix-template",
      "bundle",
    );
    if (parsed.status !== "ok") {
      return protocolResponse(parsed.status === "malformed" ? 400 : 404);
    }
    const logicalPath = parsed.segments.join("/");
    const activeIdentity = dependencies.registry.bundleFor(dependencies.grant);
    const loader = dependencies.templateLoader;
    if (
      activeIdentity === undefined ||
      loader === undefined
    ) {
      return protocolResponse(404);
    }
    try {
      const bundle = snapshotTemplateBundle(
        await loader.load(
          activeIdentity.id,
          activeIdentity.version,
          activeIdentity.digest,
        ),
      );
      if (!sameBundleIdentity(bundle.identity, activeIdentity)) {
        return protocolResponse(404);
      }
      const file = bundle.files.find(({ path }) => path === logicalPath);
      if (file === undefined) {
        return protocolResponse(404);
      }
      const bytes = copySnapshot(
        Reflect.apply(file.readBytes, file.owner, []) as Uint8Array,
      );
      if (
        bytes.byteLength !== file.size ||
        digest(bytes) !== file.sha256
      ) {
        return protocolResponse(404);
      }
      const prepared = prepareBytesResponse(
        bytes,
        file.mediaType,
        request,
        false,
      );
      const finalIdentity = dependencies.registry.bundleFor(
        dependencies.grant,
      );
      if (
        finalIdentity === undefined ||
        !sameBundleIdentity(bundle.identity, finalIdentity)
      ) {
        return protocolResponse(404);
      }
      return preparedBytesResponse(prepared);
    } catch {
      return protocolResponse(404);
    }
  };
}

function snapshotTemplateBundle(value: unknown): TemplateBundleSnapshot {
  const bundle = ownDataObject(value, ["files", "manifest"]);
  const manifest = ownDataObject(bundle.values.manifest, [
    "digest",
    "id",
    "version",
  ]);
  const digestValue = manifest.values.digest;
  const id = manifest.values.id;
  const version = manifest.values.version;
  if (
    typeof digestValue !== "string" ||
    !/^[a-f0-9]{64}$/u.test(digestValue) ||
    typeof id !== "string" ||
    typeof version !== "string"
  ) {
    throw unavailable();
  }
  const identity = Object.freeze({ digest: digestValue, id, version });
  const files = snapshotDataArray(bundle.values.files).map((file) =>
    snapshotTemplateFile(file),
  );
  return Object.freeze({
    files: Object.freeze(files),
    identity,
  });
}

function snapshotTemplateFile(value: unknown): TemplateFileSnapshot {
  const file = ownDataObject(value, [
    "mediaType",
    "path",
    "readBytes",
    "sha256",
    "size",
  ]);
  const mediaType = file.values.mediaType;
  const path = file.values.path;
  const readBytes = file.values.readBytes;
  const sha256 = file.values.sha256;
  const size = file.values.size;
  if (
    typeof mediaType !== "string" ||
    mediaType.length === 0 ||
    /[\r\n]/u.test(mediaType) ||
    typeof path !== "string" ||
    path.length === 0 ||
    typeof readBytes !== "function" ||
    typeof sha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(sha256) ||
    typeof size !== "number" ||
    !Number.isSafeInteger(size) ||
    size < 0
  ) {
    throw unavailable();
  }
  return Object.freeze({
    mediaType,
    owner: file.owner,
    path,
    readBytes: readBytes as () => Uint8Array,
    sha256,
    size,
  });
}

function snapshotDataArray(value: unknown): readonly unknown[] {
  if (
    value === null ||
    typeof value !== "object" ||
    isProxy(value) ||
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype
  ) {
    throw unavailable();
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const ownKeys = Reflect.ownKeys(descriptors);
  const lengthDescriptor = descriptors["length"] as
    | PropertyDescriptor
    | undefined;
  if (
    lengthDescriptor === undefined ||
    !("value" in lengthDescriptor) ||
    typeof lengthDescriptor.value !== "number" ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < 0 ||
    ownKeys.length !== lengthDescriptor.value + 1 ||
    ownKeys.some((key) => typeof key !== "string") ||
    Array.from(
      { length: lengthDescriptor.value },
      (_, index) => descriptors[String(index)],
    ).some((descriptor) => descriptor === undefined || !("value" in descriptor))
  ) {
    throw unavailable();
  }
  return Array.from(
    { length: lengthDescriptor.value },
    (_, index) => descriptors[String(index)]!.value,
  );
}

function ownDataObject(
  value: unknown,
  requiredKeys: readonly string[],
): { readonly owner: object; readonly values: Readonly<Record<string, unknown>> } {
  if (
    value === null ||
    typeof value !== "object" ||
    isProxy(value) ||
    Array.isArray(value)
  ) {
    throw unavailable();
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw unavailable();
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const ownKeys = Reflect.ownKeys(descriptors);
  if (
    ownKeys.some((key) => {
      if (typeof key !== "string") {
        return true;
      }
      const descriptor = descriptors[key];
      return descriptor === undefined || !("value" in descriptor);
    }) ||
    requiredKeys.some((key) => descriptors[key] === undefined)
  ) {
    throw unavailable();
  }
  return {
    owner: value,
    values: Object.freeze(
      Object.fromEntries(
        requiredKeys.map((key) => [key, descriptors[key]!.value]),
      ),
    ),
  };
}

function sameBundleIdentity(
  actual: RenderBundleIdentity,
  expected: RenderBundleIdentity,
): boolean {
  return (
    actual.id === expected.id &&
    actual.version === expected.version &&
    actual.digest === expected.digest
  );
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function unavailable(): TypeError {
  return new TypeError("Verified template bundle unavailable");
}
