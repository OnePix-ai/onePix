import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { electronPublicUpdateFetch } from "../src/main/electron-public-update-fetch.js";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("electron", () => ({ net: { request } }));

const githubURL = "https://github.com/OnePix-ai/onePix/releases/download/v0.1.0-rc.11/test.dmg";
const cdnURL = "https://release-assets.githubusercontent.com/test.dmg";

function clientRequest() {
  const client = Object.assign(new EventEmitter(), {
    abort: vi.fn(() => client.emit("close")),
    end: vi.fn(),
    followRedirect: vi.fn(),
  });
  request.mockReturnValue(client);
  return client;
}

describe("Electron public update requests", () => {
  beforeEach(() => request.mockReset());

  it("returns the GitHub redirect for validation without following it", async () => {
    const client = clientRequest();
    const result = electronPublicUpdateFetch(githubURL, { redirect: "manual" });
    client.emit("redirect", 302, "GET", cdnURL, { location: [cdnURL] });

    const response = await result;
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(cdnURL);
    expect(client.followRedirect).not.toHaveBeenCalled();
    expect(client.abort).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      url: githubURL,
      credentials: "omit",
      redirect: "manual",
    }));
  });

  it("uses the same anonymous transport for checks and streams response data", async () => {
    const client = clientRequest();
    const result = electronPublicUpdateFetch(githubURL, {
      redirect: "error",
      headers: { accept: "application/vnd.github+json" },
    });
    const stream = Object.assign(new PassThrough(), { statusCode: 200, headers: { "content-length": "2" } });
    client.emit("response", stream);
    const response = await result;
    expect(response.headers.get("content-length")).toBe("2");
    stream.end("[]");
    expect(await response.json()).toEqual([]);
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      credentials: "omit",
      redirect: "error",
      headers: { accept: "application/vnd.github+json" },
    }));
  });

  it("aborts an installer transfer even after its headers arrived", async () => {
    const client = clientRequest();
    const controller = new AbortController();
    const result = electronPublicUpdateFetch(cdnURL, { redirect: "manual", signal: controller.signal });
    const stream = Object.assign(new PassThrough(), { statusCode: 200, headers: {} });
    client.emit("response", stream);
    const reader = (await result).body!.getReader();
    const read = reader.read();
    controller.abort();

    await expect(read).rejects.toMatchObject({ name: "AbortError" });
    expect(client.abort).toHaveBeenCalledOnce();
    expect(stream.destroyed).toBe(true);
  });
});
