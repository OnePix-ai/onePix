import { expectTypeOf, test } from "vitest";

import type {
  MediaUseCasePort,
  RenderUseCaseRequest,
  RenderUseCasePort,
  SpeechUseCasePort,
} from "../src/media-ports.js";
import type { JsonObject } from "../src/ports.js";
import type {
  ArtifactRef,
  PreviewRef,
  ResourceRef,
  TemplateBundleRef,
} from "@onepix/domain";

test("media use-case ports accept opaque refs and return opaque refs", () => {
  expectTypeOf<RenderUseCasePort["render"]>().returns.resolves.toEqualTypeOf<PreviewRef>();
  expectTypeOf<MediaUseCasePort["process"]>().returns.resolves.toEqualTypeOf<ArtifactRef>();
  expectTypeOf<SpeechUseCasePort["synthesize"]>().returns.resolves.toEqualTypeOf<ArtifactRef>();
  expectTypeOf<Parameters<MediaUseCasePort["process"]>[0]["source"]>().toEqualTypeOf<ResourceRef>();
});

test("media use-case ports cannot substitute an artifact ref for a resource ref", () => {
  expectTypeOf<ArtifactRef>().not.toMatchTypeOf<ResourceRef>();
});

test("render requests require parsed template bundle refs", () => {
  expectTypeOf<RenderUseCaseRequest["bundle"]>().toEqualTypeOf<TemplateBundleRef>();
  expectTypeOf<{
    digest: string;
    id: string;
    version: string;
  }>().not.toMatchTypeOf<RenderUseCaseRequest["bundle"]>();
});

test("render request parameters accept JSON values only", () => {
  expectTypeOf<RenderUseCaseRequest["parameters"]>().toEqualTypeOf<JsonObject>();
  expectTypeOf<{ created_at: Date }>().not.toMatchTypeOf<RenderUseCaseRequest["parameters"]>();
  expectTypeOf<{ transform: () => string }>().not.toMatchTypeOf<
    RenderUseCaseRequest["parameters"]
  >();
});
