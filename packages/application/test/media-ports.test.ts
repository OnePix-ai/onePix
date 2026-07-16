import { expectTypeOf, test } from "vitest";

import type {
  MediaUseCasePort,
  RenderUseCasePort,
  SpeechUseCasePort,
} from "../src/media-ports.js";
import type { ArtifactRef, PreviewRef, ResourceRef } from "@onepix/domain";

test("media use-case ports accept opaque refs and return opaque refs", () => {
  expectTypeOf<RenderUseCasePort["render"]>().returns.resolves.toEqualTypeOf<PreviewRef>();
  expectTypeOf<MediaUseCasePort["process"]>().returns.resolves.toEqualTypeOf<ArtifactRef>();
  expectTypeOf<SpeechUseCasePort["synthesize"]>().returns.resolves.toEqualTypeOf<ArtifactRef>();
  expectTypeOf<Parameters<MediaUseCasePort["process"]>[0]["source"]>().toEqualTypeOf<ResourceRef>();
});

test("media use-case ports cannot substitute an artifact ref for a resource ref", () => {
  expectTypeOf<ArtifactRef>().not.toMatchTypeOf<ResourceRef>();
});
