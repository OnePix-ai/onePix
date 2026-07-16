import { describe, expect, it } from "vitest";

import type { TemplateFileRecord } from "../src/template-bundle/schema.js";
import {
  validateTemplateCss,
  validateTemplateHtml,
} from "../src/template-bundle/content-policy.js";

function file(path: string, mediaType: TemplateFileRecord["mediaType"]): TemplateFileRecord {
  return {
    license: "Apache-2.0",
    mediaType,
    path: path as TemplateFileRecord["path"],
    sha256: "a".repeat(64),
    size: 1,
  };
}

const files = Object.freeze([
  file("index.html", "text/html"),
  file("styles/base.css", "text/css"),
  file("images/cover.png", "image/png"),
  file("images/poster.webp", "image/webp"),
  file("media/clip.mp4", "video/mp4"),
  file("fonts/local.woff2", "font/woff2"),
]);

describe("scriptless template content policy", () => {
  it("accepts semantic HTML, local media, CSS variables, inert metadata, and field bindings", () => {
    const html = `<!doctype html>
      <html lang="en">
        <head>
          <meta name="description" content="Local template">
          <link rel="stylesheet" href="styles/base.css">
          <style>:root { --cover: url(images/cover.png); }</style>
        </head>
        <body>
          <main data-onepix-field="title">
            <img src="images/cover.png" alt="Cover">
            <video src="media/clip.mp4" poster="images/poster.webp" muted></video>
          </main>
        </body>
      </html>`;

    const dependencies = validateTemplateHtml(html, files, "index.html");

    expect(dependencies).toEqual([
      "styles/base.css",
      "images/cover.png",
      "media/clip.mp4",
      "images/poster.webp",
    ]);
    expect(Object.isFrozen(dependencies)).toBe(true);
  });

  it("accepts local fonts and assets in nested CSS with deterministic uniqueness", () => {
    const css = `
      @font-face { font-family: Local; src: url(../fonts/local.woff2) format("woff2"); }
      :root { --accent: #c22; --cover: url(../images/cover.png); }
      .hero { background-image: var(--cover); mask-image: url(../images/cover.png); }
    `;

    const dependencies = validateTemplateCss(css, files, "styles/base.css");

    expect(dependencies).toEqual(["fonts/local.woff2", "images/cover.png"]);
    expect(Object.isFrozen(dependencies)).toBe(true);
  });

  it.each([
    ["script", "<script>globalThis.pwned = true</script>"],
    ["event handler", "<img src='images/cover.png' onerror='alert(1)'>"],
    ["iframe", "<iframe src='images/cover.png'></iframe>"],
    ["object", "<object data='images/cover.png'></object>"],
    ["embed", "<embed src='images/cover.png'>"],
    ["form", "<form action='images/cover.png'></form>"],
    ["base", "<base href='images/'>"],
    ["meta refresh", "<meta http-equiv='refresh' content='0; url=images/cover.png'>"],
    ["module preload", "<link rel='modulepreload' href='images/cover.png'>"],
    ["worker preload", "<link rel='preload' as='worker' href='images/cover.png'>"],
    ["inline SVG script surface", "<svg><script>alert(1)</script></svg>"],
  ])("rejects active HTML: %s", (_label, html) => {
    expect(() => validateTemplateHtml(html, files, "index.html")).toThrow();
  });

  it.each([
    "javascript:alert(1)",
    "http://example.test/a.png",
    "https://example.test/a.png",
    "file:///tmp/a.png",
    "data:image/png;base64,AA==",
    "blob:https://example.test/id",
    "//example.test/a.png",
    "/images/cover.png",
  ])("rejects prohibited HTML URL %j", (url) => {
    expect(() =>
      validateTemplateHtml(`<img src=${JSON.stringify(url)} alt="x">`, files, "index.html"),
    ).toThrow();
  });

  it("rejects undeclared and media-incompatible HTML dependencies", () => {
    expect(() =>
      validateTemplateHtml("<img src='images/missing.png'>", files, "index.html"),
    ).toThrow(/declared/iu);
    expect(() =>
      validateTemplateHtml("<link rel='stylesheet' href='images/cover.png'>", files, "index.html"),
    ).toThrow(/media/iu);
  });

  it("requires font-face sources to reference declared font media", () => {
    expect(() =>
      validateTemplateCss(
        "@font-face { font-family: Wrong; src: url(../images/cover.png) }",
        files,
        "styles/base.css",
      ),
    ).toThrow(/media/iu);
  });

  it.each([
    ["import", "@import url('../styles/base.css');"],
    ["remote URL", ".x { background: url(https://example.test/x.png) }"],
    ["data URL", ".x { background: url(data:image/png;base64,AA==) }"],
    ["absolute URL", ".x { background: url(/images/cover.png) }"],
    ["protocol relative URL", ".x { background: url(//example.test/x.png) }"],
    ["undeclared URL", ".x { background: url(../images/missing.png) }"],
    ["script expression", ".x { width: expression(alert(1)) }"],
    ["browser behavior", ".x { behavior: url(../images/cover.png) }"],
    ["system-local font", "@font-face { src: local('Arial') }"],
    ["namespace loader", "@namespace url(https://example.test/x);"],
  ])("rejects active or non-local CSS: %s", (_label, css) => {
    expect(() => validateTemplateCss(css, files, "styles/base.css")).toThrow();
  });

  it("parses URL-bearing inline and style-block CSS through the same policy", () => {
    expect(() =>
      validateTemplateHtml(
        "<style>.x{background:url(https://example.test/x)}</style>",
        files,
        "index.html",
      ),
    ).toThrow();
    expect(() =>
      validateTemplateHtml(
        "<div style=\"background:url('images/missing.png')\"></div>",
        files,
        "index.html",
      ),
    ).toThrow(/declared/iu);
  });
});
