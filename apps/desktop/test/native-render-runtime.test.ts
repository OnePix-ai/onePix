import { appendFile, mkdtemp, realpath, rm } from "node:fs/promises";
import { readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { mediaLimits } from "@onepix/media";
import { renderRequestedPayloadSchema } from "@onepix/contracts";
import { parseTemplateManifest } from "@onepix/resources";
import { StandaloneRenderHost } from "@onepix/node-engine/standalone";
import { buildDocumentRuntime } from "../src/build/document-runtime.js";

it("runs the verified style worker twice in a clean installation with scoped fonts and no browser", async () => {
  const directory = await mkdtemp(join(await realpath(tmpdir()), "onepix-native-style-"));
  const templates = resolve("resources/templates");
  const id = "onepix.1920x1080.image-film";
  const version = "1.0.0";
  const root = join(templates, "builtin", id, version);
  const manifest = parseTemplateManifest(JSON.parse(readFileSync(join(root, readdirSync(root)[0]!, "manifest.json"), "utf8")));
  const events: string[] = [];
  let loads = 0;
  const host = new StandaloneRenderHost({
    documentRuntimeRoot: directory,
    content: { async read() { throw Error("Unexpected external resource"); } },
    templateLoader: { async load() {
      loads++;
      return { manifest, files: manifest.files.map(file => ({
        ...file, readBytes: () => Uint8Array.from(readFileSync(join(templates, "blobs/sha256", file.sha256.slice(0, 2), file.sha256))),
      })) };
    } },
    lifecycle: event => events.push(event.kind),
  });
  try {
    await buildDocumentRuntime(directory);
    expect(await host.available()).toBe(true);
    const bundle = {id, version, digest: manifest.digest};
    const task_id = "task_" + "a".repeat(26);
    const request = renderRequestedPayloadSchema.parse({
      grant_scope: { bundle, task_id, purpose: "preview", media: [], resources: [] },
      request: {
        schema_version: 1, bundle, task_id, request_id: "render_" + "b".repeat(26),
        correlation_id: "correlation_" + "c".repeat(26), purpose: "preview",
        expected_canvas: {width: 1920, height: 1080}, timeout_ms: 20_000,
        max_png_bytes: mediaLimits.maxPngBytes, resource_grants: {},
        parameters: {title: "木木与小小王国", text: "我一定可以！"}, measure_text: ["title", "text"],
      },
    });
    const first = await host.render(request, new AbortController().signal);
    expect(first.text_measurements).toMatchObject([{visible:true, overflow:false}, {visible:true, overflow:false}]);
    const next = await host.render(request, new AbortController().signal);
    expect(next.png_sha256).toBe(first.png_sha256);
    // In the isolated worker these code points resolve to the exact same
    // .notdef box. Never claim that such a capture is a usable title.
    for (const [title, measure_text] of [["月亮🌙", ["title"]], ["👑", undefined]] as const) {
      await expect(host.render({ ...request, request: {
        ...request.request, parameters: { ...request.request.parameters, title },
        ...(measure_text ? { measure_text: [...measure_text] } : { measure_text: [] }),
      } }, new AbortController().signal).then(() => undefined)).rejects.toThrow(/missing glyph/i);
    }
    expect(loads).toBe(4);
    await appendFile(join(directory, "style-worker.mjs"), "\n// changed since verification");
    expect(await host.available()).toBe(false);
  } finally {
    await host.close();
    await rm(directory, {recursive: true, force: true});
  }
  expect(events).toEqual(["render_started","render_ready","render_settled","render_started","render_ready","render_settled",
    "render_started","render_settled","render_started","render_settled","renderer_closed"]);
}, 90_000);
