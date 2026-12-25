import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { app } from "electron";
import { PNG } from "pngjs";
import { taskIdSchema } from "@onepix/domain";
import { mediaLimits, renderRequestSchema } from "@onepix/media";
import { ImmutableTemplateBundleLoader, ImmutableTemplateCatalog } from "@onepix/resources/node";
import { StandaloneRenderHost } from "../../../packages/node-engine/src/render.js";

const args = process.argv.slice(-7);
function arg(index: number) {
  const value = args[index];
  if (!value) throw Error("Missing native rendering fixture argument");
  return value;
}
const resultPath = arg(0), documentRuntimeRoot = arg(1), resourcesRoot = arg(6);
const progress: string[] = [];
function record(stage: string) {
  progress.push(stage);
  writeFileSync(resultPath + ".progress", JSON.stringify(progress));
}
const watchdog = setTimeout(() => {
  writeFileSync(resultPath, JSON.stringify({fatal: "Native rendering watchdog expired", progress}));
  app.exit(2);
}, 40_000);
app.setPath("userData", arg(5));

async function main() {
  let webContents = 0, fontReads = 0, visualReads = 0, outsideReads = 0;
  app.on("web-contents-created", () => { webContents++; });
  await app.whenReady();
  const loader = new ImmutableTemplateBundleLoader(resourcesRoot);
  const entry = (await new ImmutableTemplateCatalog(resourcesRoot).list())
    .find(value => value.id === "onepix.1080x1920.image-cartoon");
  if (!entry) throw Error("Missing native style fixture");
  const {id, version, digest} = entry;
  const bundle = {id, version, digest};
  const task_id = "task_01j00000000000000000000000";
  const request = renderRequestSchema.parse({
    bundle, correlation_id: "correlation_01j00000000000000000000000",
    expected_canvas: {height: entry.canvas.height, width: entry.canvas.width},
    max_png_bytes: mediaLimits.maxPngBytes, measure_text: ["title"],
    parameters: Object.fromEntries(Object.entries(entry.parameters).map(([key, rule]) => [key, rule.default])),
    purpose: "preview", request_id: "render_01j00000000000000000000000", resource_grants: {},
    schema_version: 1, task_id, timeout_ms: mediaLimits.renderTimeoutMs,
  });
  const grant_scope = { bundle: request.bundle, purpose: request.purpose, task_id: request.task_id, media: [], resources: [] };
  const payload = { request, grant_scope };
  const probes = {
    digest: "<!-- untrusted modification -->",
    http: `<img src="${arg(2)}">`,
    https: `<link rel="stylesheet" href="${arg(3)}">`,
    script: `<script>new WebSocket("${arg(4)}")</script>`,
    stylesheet: `body{background-image:url("${arg(2)}")}`,
  };
  let mutation: keyof typeof probes | undefined;
  const host = new StandaloneRenderHost({
    documentRuntimeRoot,
    content: { async read() { outsideReads++; throw Error("No task content granted"); } },
    templateLoader: { async load(...keys) {
      const template = await loader.load(...keys);
      return {
        ...template,
        files: template.files.map(file => {
          const change = mutation;
          if (change && file.mediaType === (change === "stylesheet" ? "text/css" : "text/html")) {
            const bytes = Buffer.concat([file.readBytes(), Buffer.from(probes[change])]);
            // Keep the digest invalid only for the integrity test. All other
            // probes reach the native declarative parser with intact bytes.
            return { ...file, size: bytes.length,
              sha256: change === "digest" ? file.sha256 : createHash("sha256").update(bytes).digest("hex"),
              readBytes: () => new Uint8Array(bytes),
            };
          }
          return { ...file, readBytes() {
            if (file.mediaType.startsWith("font/")) fontReads++;
            if (file.mediaType.startsWith("image/")) visualReads++;
            return file.readBytes();
          }};
        }),
      };
    }},
  });
  const signal = new AbortController().signal;
  const rejected: string[] = [];
  async function mustReject(key: string, attempt: () => Promise<unknown>) {
    record(key);
    try { await attempt(); } catch { rejected.push(key); return; }
    throw Error("Unexpected native render success: " + key);
  }
  try {
    const otherTask = taskIdSchema.parse("task_01j00000000000000000000001");
    await mustReject("scope", () => host.render({...payload, grant_scope:{...grant_scope, task_id: otherTask}}, signal));
    await mustReject("cancelled", () => host.render(payload, AbortSignal.abort()));
    for (const name of Object.keys(probes) as (keyof typeof probes)[]) {
      mutation = name;
      await mustReject(name, () => host.render(payload, signal));
    }
    mutation = undefined;
    fontReads = 0;
    visualReads = 0;
    record("clean-render");
    const rendered = await host.render(payload, signal);
    const png = PNG.sync.read(Buffer.from(rendered.png));
    const pixels = new Uint32Array(png.data.buffer, png.data.byteOffset, png.width * png.height);
    await host.close();
    await mustReject("closed", () => host.render(payload, signal));
    return {
      electron: process.versions.electron, executable: process.execPath, runtimeArch: process.arch,
      webContents, rejected, outsideReads, fontReads, visualReads,
      nonblank: pixels.some(pixel => pixel !== pixels[0]),
      fontReady: rendered.text_measurements?.[0]?.font.ready,
      render: {width: png.width, height: png.height, pngBytes: rendered.png.byteLength},
    };
  } finally {
    await host.close();
  }
}

void main().then(result => {
  clearTimeout(watchdog);
  writeFileSync(resultPath, JSON.stringify(result));
  app.quit();
}, error => {
  clearTimeout(watchdog);
  writeFileSync(resultPath, JSON.stringify({fatal: String(error), progress}));
  app.exit(1);
});
