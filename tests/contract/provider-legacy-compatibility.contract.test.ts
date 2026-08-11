import { readFile } from "node:fs/promises";

import { parseBoundedProviderJson } from "@onepix/provider-adapters";
import { describe, expect, it } from "vitest";

const fixtureRoot = new URL("../fixtures/compatibility/providers/", import.meta.url);

describe("frozen provider compatibility", () => {
  it.each([
    "dashscope-video-success.json",
    "image-success.json",
    "kling-video-success.json",
    "llm-success.json",
    "openai-image-success.json",
    "seedream-image-success.json",
    "video-success.json",
    "vision-success.json",
  ])("parses bounded reviewed fixture %s", async (name) => {
    const bytes = await readFile(new URL(name, fixtureRoot));
    expect(parseBoundedProviderJson(bytes)).toEqual(JSON.parse(bytes.toString("utf8")));
  });

  it.each([
    "error-auth.json",
    "error-rate-limit.json",
    "error-server.json",
  ])("preserves reviewed error fixture %s without exposing transport state", async (name) => {
    const bytes = await readFile(new URL(name, fixtureRoot));
    expect(parseBoundedProviderJson(bytes)).toEqual(JSON.parse(bytes.toString("utf8")));
  });
});
