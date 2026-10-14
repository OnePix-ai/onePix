import { createHash } from "node:crypto";
import { isProxy } from "node:util/types";

import type { ProtocolHandler } from "../protocols.js";

import type {
  ActiveRenderGrant,
  RenderGrantRegistry,
} from "./grant-registry.js";
import {
  exactByteSnapshot,
  isReadMethod,
  parseScopedProtocolUrl,
  prepareBytesResponse,
  preparedBytesResponse,
  protocolResponse,
  type PreparedBytesResponse,
} from "./render-protocol.js";

export interface VerifiedContent {
  readonly bytes: Uint8Array;
  close(): Promise<void>;
  readonly mediaType: string;
  readonly sha256: string;
}

export interface ExpectedVerifiedContent {
  readonly maxBytes: number;
  readonly sha256: string;
  readonly size: number;
}

export interface VerifiedContentPort {
  read(
    target: string,
    expected: Readonly<ExpectedVerifiedContent>,
    ownerTaskId: string,
  ): Promise<VerifiedContent>;
}

interface ContentProtocolDependencies {
  readonly content?: VerifiedContentPort;
  readonly grant: ActiveRenderGrant;
  readonly registry: RenderGrantRegistry;
}

interface VerifiedContentSnapshot {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly byteLength: number;
  readonly mediaType: string;
  readonly sha256: string;
}

interface CapturedClose {
  readonly close: () => Promise<void>;
  readonly owner: object;
}

interface CapturedVerifiedContent {
  readonly close: CapturedClose | undefined;
  readonly descriptors: PropertyDescriptorMap;
  readonly owner: object;
}

export function createResourceProtocolHandler(
  dependencies: ContentProtocolDependencies,
): ProtocolHandler {
  return createContentProtocolHandler(
    dependencies,
    "resource",
    "onepix-resource",
    false,
  );
}

export function createContentProtocolHandler(
  dependencies: ContentProtocolDependencies,
  protocol: "media" | "resource",
  scheme: "onepix-media" | "onepix-resource",
  allowRange: boolean,
): ProtocolHandler {
  return async (request) => {
    if (!isReadMethod(request)) {
      return protocolResponse(405);
    }
    const parsed = parseScopedProtocolUrl(request.url, scheme, protocol);
    if (parsed.status !== "ok") {
      return protocolResponse(parsed.status === "malformed" ? 400 : 404);
    }
    const digest = parsed.segments[0];
    if (
      parsed.segments.length !== 1 ||
      digest === undefined ||
      !/^[a-f0-9]{64}$/u.test(digest) ||
      dependencies.content === undefined
    ) {
      return protocolResponse(404);
    }
    const operation = dependencies.registry.withContent(
      dependencies.grant,
      protocol,
      digest,
      async (target, expectedMediaType, size, maxBytes, ownerTaskId) => {
        let close: CapturedClose | undefined;
        let closeSucceeded = false;
        let prepared: PreparedBytesResponse | undefined;
        try {
          const expected = Object.freeze({ maxBytes, sha256: digest, size });
          const captured = captureVerifiedContent(
            await dependencies.content!.read(target, expected, ownerTaskId),
          );
          close = captured.close;
          const opened = snapshotVerifiedContent(captured);
          if (
            opened.byteLength !== size ||
            opened.byteLength > maxBytes
          ) {
            prepared = undefined;
          } else if (
            opened.sha256 !== digest ||
            opened.mediaType !== expectedMediaType ||
            createHash("sha256").update(opened.bytes).digest("hex") !== digest ||
            !dependencies.registry.hasContent(
              dependencies.grant,
              protocol,
              digest,
            )
          ) {
            prepared = undefined;
          } else {
            prepared = prepareBytesResponse(
              opened.bytes,
              expectedMediaType,
              request,
              allowRange,
            );
          }
        } catch {
          prepared = undefined;
        } finally {
          if (close !== undefined) {
            closeSucceeded = await closeVerifiedContent(close);
          }
        }
        if (
          prepared === undefined ||
          !closeSucceeded ||
          !dependencies.registry.hasContent(
            dependencies.grant,
            protocol,
            digest,
          )
        ) {
          return protocolResponse(404);
        }
        return preparedBytesResponse(prepared);
      },
    );
    return operation === undefined
      ? protocolResponse(404)
      : await operation;
  };
}

function captureVerifiedContent(value: unknown): CapturedVerifiedContent {
  if (
    value === null ||
    typeof value !== "object" ||
    isProxy(value) ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new TypeError("Verified content unavailable");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const closeDescriptor = descriptors.close;
  const close =
    closeDescriptor !== undefined &&
    "value" in closeDescriptor &&
    typeof closeDescriptor.value === "function"
      ? {
          close: closeDescriptor.value as () => Promise<void>,
          owner: value,
        }
      : undefined;
  return { close, descriptors, owner: value };
}

function snapshotVerifiedContent(
  captured: CapturedVerifiedContent,
): VerifiedContentSnapshot {
  const { descriptors } = captured;
  const expectedKeys = ["bytes", "close", "mediaType", "sha256"] as const;
  const ownKeys = Reflect.ownKeys(descriptors);
  if (
    ownKeys.length !== expectedKeys.length ||
    ownKeys.some(
      (key) =>
        typeof key !== "string" ||
        !expectedKeys.some((expected) => expected === key),
    ) ||
    expectedKeys.some((key) => {
      const descriptor = descriptors[key];
      return descriptor === undefined || !("value" in descriptor);
    })
  ) {
    throw new TypeError("Verified content unavailable");
  }
  const bytes = exactByteSnapshot(descriptors.bytes!.value);
  const mediaType = descriptors.mediaType!.value;
  const sha256 = descriptors.sha256!.value;
  if (
    captured.close === undefined ||
    typeof mediaType !== "string" ||
    typeof sha256 !== "string"
  ) {
    throw new TypeError("Verified content unavailable");
  }
  return {
    bytes: bytes.bytes,
    byteLength: bytes.byteLength,
    mediaType,
    sha256,
  };
}

async function closeVerifiedContent(
  captured: CapturedClose,
): Promise<boolean> {
  try {
    await Reflect.apply(captured.close, captured.owner, []);
    return true;
  } catch {
    return false;
  }
}
