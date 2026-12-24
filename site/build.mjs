// Publish an allowlist, never the source tree, private previews or a working data directory.
import { appendFile, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { canPublish, checkFiles, chooseRelease, fetchReleases, renderRelease } from "./releases.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = join(root, "dist", "pages");
const files = new Map([
  ["site.js", "site/site.js"],
  ["site.css", "site/site.css"],
  ["assets/icon.svg", "resources/brand/onepix-icon.svg"],
  ["assets/platform.webp", "resources/template-sources/images/cinema-still-composition-16x9.webp"],
  ["assets/shore.webp", "resources/template-sources/images/coastal-wellness-16x9.webp"],
  ["assets/frames.webp", "resources/template-sources/images/hand-drawn-social-satire-16x9.webp"],
]);
for (const locale of ["zh", "en"]) {
  for (const file of ["workspace", "conversation-dark", "assets", "manual-parameters", "styles", "model-settings"]) {
    const image = locale + "/" + file + ".png";
    files.set("assets/" + image, "docs/user-guide/images/" + image);
  }
}
const mode = process.argv[2];
if (mode && !["--check-release", "--deploy"].includes(mode)) throw new Error("Unexpected site build option");
const release = chooseRelease(await fetchReleases());
console.log("Latest stable onePix release", release.tag);
if (mode === "--check-release" && process.env.RELEASE_TAG !== release.tag) {
  console.log("Ignoring a release outside the latest stable version.");
  process.exit(0);
}
if (mode === "--deploy") {
  const live = await fetch("https://onepix-ai.github.io/onePix/?check=" + Date.now(), {
    signal: AbortSignal.timeout(30000),
  });
  if (!live.ok && live.status !== 404) throw new Error("Cannot check deployed version, HTTP " + live.status);
  const skipUnchanged = ["schedule", "workflow_run"].includes(process.env.GITHUB_EVENT_NAME);
  if (!canPublish(release, live.ok ? await live.text() : "", skipUnchanged)) {
    console.log("The published version is current.");
    process.exit(0);
  }
}
await checkFiles(release, fetch, mode === "--deploy");
if (mode === "--check-release") process.exit(0);
const html = renderRelease(await readFile(join(root, "site/index.html"), "utf8"), release);
await mkdir(join(root, "dist"), {recursive: true});
const stage = await mkdtemp(join(root, "dist", "pages-"));
try {
  await writeFile(join(stage, "index.html"), html);
  if (!release.manifest) await writeFile(join(stage, release.checksumURL), release.checksums);
  for (const [target, source] of files) {
    const dest = join(stage, target);
    await mkdir(join(dest, ".."), {recursive: true});
    await copyFile(join(root, source), dest);
  }
  await writeFile(join(stage, ".nojekyll"), "");
  await rm(output, {recursive: true, force: true});
  await rename(stage, output);
} finally {
  await rm(stage, {recursive: true, force: true});
}
console.log("Static site ready in dist/pages");
if (mode === "--deploy" && process.env.GITHUB_OUTPUT) {
  await appendFile(process.env.GITHUB_OUTPUT, "ready=true\n");
}
