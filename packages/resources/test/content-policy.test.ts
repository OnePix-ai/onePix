import postcss from "postcss";
import { describe, expect, it, vi } from "vitest";

import {
  type TemplateFileRecord,
  validateTemplateCss,
  validateTemplateHtml,
} from "@onepix/resources";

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
  file("media/song.mp3", "audio/mpeg"),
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

  it("disables source maps when parsing template CSS", () => {
    const css = ".hero { background-image: url(../images/cover.png); }";
    const parse = vi.spyOn(postcss, "parse");
    try {
      expect(validateTemplateCss(css, files, "styles/base.css")).toEqual(["images/cover.png"]);
      expect(parse).toHaveBeenCalledWith(css, expect.objectContaining({ map: false }));
    } finally {
      parse.mockRestore();
    }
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
    ["frame", "<frameset><frame src='index.html'></frameset>"],
    ["frameset", "<frameset></frameset>"],
    ["applet", "<applet code='images/cover.png'></applet>"],
  ])("rejects active HTML: %s", (_label, html) => {
    expect(() => validateTemplateHtml(html, files, "index.html")).toThrow();
  });

  it("rejects ping and srcset instead of partially parsing network-bearing lists", () => {
    expect(() =>
      validateTemplateHtml(
        "<a href='#target' ping='https://example.test/audit'>target</a>",
        files,
        "index.html",
      ),
    ).toThrow(/ping/iu);
    expect(() =>
      validateTemplateHtml(
        "<img src='images/cover.png' srcset='images/cover.png 1x'>",
        files,
        "index.html",
      ),
    ).toThrow(/srcset/iu);
  });

  it("assigns source media roles from picture, video, and audio parents", () => {
    expect(
      validateTemplateHtml(
        "<picture><source src='images/cover.png'></picture><video><source src='media/clip.mp4'></video><audio><source src='media/song.mp3'></audio>",
        files,
        "index.html",
      ),
    ).toEqual(["images/cover.png", "media/clip.mp4", "media/song.mp3"]);
  });

  it.each([
    ["source outside media", "<source src='images/cover.png'>"],
    ["picture source with video", "<picture><source src='media/clip.mp4'></picture>"],
    ["video source with image", "<video><source src='images/cover.png'></video>"],
    ["audio source with video", "<audio><source src='media/clip.mp4'></audio>"],
    ["image src with audio", "<img src='media/song.mp3'>"],
    ["video src with audio", "<video src='media/song.mp3'></video>"],
    ["audio src with video", "<audio src='media/clip.mp4'></audio>"],
    ["poster with video", "<video poster='media/clip.mp4'></video>"],
  ])("rejects mismatched HTML media role: %s", (_label, html) => {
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

  it("requires every ordinary CSS URL to reference declared image media", () => {
    expect(() =>
      validateTemplateCss(
        ".download { background: url(../fonts/local.woff2) }",
        files,
        "styles/base.css",
      ),
    ).toThrow(/media/iu);
  });

  it("canonicalizes escaped safe CSS identifiers before policy checks", () => {
    expect(
      validateTemplateCss(
        String.raw`@m\65 dia screen { .hero { background: u\72 l(../images/cover.png) } }`,
        files,
        "styles/base.css",
      ),
    ).toEqual(["images/cover.png"]);
  });

  it.each([
    ["remote HTTPS string", `.x { background: image("https://example.test/x.png") }`],
    ["file URL string", `.x { background: image("file:///tmp/x.png") }`],
    ["undeclared relative string", `.x { background: image("../images/missing.png") }`],
    ["mixed-case spelling", `.x { background: ImAgE("../images/cover.png") }`],
    ["escaped spelling", String.raw`.x { background: im\61 ge("../images/cover.png") }`],
    ["nested function", `.x { background: var(--fallback, image("../images/cover.png")) }`],
  ])("rejects CSS image() string URL bypass: %s", (_label, css) => {
    expect(() => validateTemplateCss(css, files, "styles/base.css")).toThrow(/image/iu);
  });

  it.each([
    ["style block", `<style>.x { background: image("https://example.test/x.png") }</style>`],
    ["inline style", `<div style="background: image('file:///tmp/x.png')"></div>`],
  ])("rejects CSS image() in HTML: %s", (_label, html) => {
    expect(() => validateTemplateHtml(html, files, "index.html")).toThrow(/image/iu);
  });

  it.each([
    ["remote string", `.x { background: src("https://example.test/x.png") }`],
    ["escaped nested spelling", String.raw`.x { background: var(--fallback, s\72 c("../images/missing.png")) }`],
  ])("rejects CSS src() string URL bypass: %s", (_label, css) => {
    expect(() => validateTemplateCss(css, files, "styles/base.css")).toThrow(/src/iu);
  });

  it.each([
    ["hex-escaped import", String.raw`@\69 mport url('../images/cover.png');`],
    ["simple-escaped import", String.raw`@\import url('../images/cover.png');`],
    ["hex-escaped behavior", String.raw`.x { beha\76 ior: url(../images/cover.png) }`],
    ["hex-escaped binding", String.raw`.x { -moz-\62 inding: url(../images/cover.png) }`],
    ["mixed-case expression", ".x { width: ExPrEsSiOn(alert(1)) }"],
    ["hex-escaped expression", String.raw`.x { width: e\78 pression(alert(1)) }`],
    ["simple-escaped paint", String.raw`.x { background: \paint(worklet) }`],
    ["hex-escaped local", String.raw`@font-face { src: lo\63 al('Arial') }`],
    ["hex-escaped image-set", String.raw`.x { background: image-se\74 (url(../images/cover.png)) }`],
    ["escaped remote URL", String.raw`.x { background: u\72 l(\68 ttps://example.test/x.png) }`],
    ["escaped protocol-relative URL", String.raw`.x { background: url(\2f\2f example.test/x.png) }`],
    ["escaped absolute URL", String.raw`.x { background: url(\2f images/cover.png) }`],
    [
      "comments and nested function",
      String.raw`.x { background: var(--fallback, u\72 l(/* hidden */\68 ttps://example.test/x.png)) }`,
    ],
  ])("rejects canonicalized CSS bypass: %s", (_label, css) => {
    expect(() => validateTemplateCss(css, files, "styles/base.css")).toThrow();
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
