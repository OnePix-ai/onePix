// Publish an allowlist, never the source tree, private previews or a working data directory.
import { copyFile, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = join(root, "dist", "pages");
const files = new Map([
  ["index.html", "site/index.html"],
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
await mkdir(join(root, "dist"), {recursive: true});
const stage = await mkdtemp(join(root, "dist", "pages-"));
try {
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
