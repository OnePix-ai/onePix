# Unified Brand Icon Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Promote the approved medium-proportion onePix / 一素 mark to the single canonical brand asset and use it for packaged desktop applications and the renderer header.

**Architecture:** Keep one vector master under `resources/brand`, derive reviewed PNG/ICNS/ICO artifacts from the same 1024-unit geometry, and point both Electron Builder and the renderer at that canonical family. Contract tests lock the geometry, oriental-modern color treatment, platform files, packaging paths, and header usage so later branding cannot silently diverge.

**Tech Stack:** SVG, PNG, ICNS, ICO, Electron Builder 26, React 19, Vite, Vitest, pngjs, YAML.

## Global Constraints

- Product-facing naming remains exactly `onePix` and `一素`.
- The approved geometry is a 1024×1024 field with a 288×288 centered vermilion pixel and a 120-pixel centered black horizontal stroke.
- The approved background is a warm paper gradient from `#DED9D0` to `#D1CAC0`, the horizontal stroke is `#1B1B19`, and the center pixel is `#D94B3D` with the reviewed restrained highlight and two-layer shadow.
- The renderer continues to consume the icon as a bundled static asset without Node.js or unrestricted filesystem access.
- Generated application assets do not introduce Python or a Python runtime into the released product.

---

### Task 1: Lock the canonical brand and package assets

**Files:**
- Create: `tests/contract/brand-icon.contract.test.ts`
- Modify: `resources/brand/onepix-icon.svg`
- Modify: `resources/brand/onepix-icon-1024.png`
- Create: `resources/brand/onepix-icon.icns`
- Create: `resources/brand/onepix-icon.ico`
- Modify: `electron-builder.yml`

**Interfaces:**
- Consumes: the approved medium SVG and PNG geometry already reviewed in `resources/brand/onepix-icon-medium.svg` and `resources/brand/onepix-icon-medium-1024.png`.
- Produces: canonical `onepix-icon.*` assets and Electron Builder `mac.icon` / `win.icon` paths.

- [ ] **Step 1: Write the failing contract test**

Create a Vitest contract that parses `onepix-icon.svg`, decodes `onepix-icon-1024.png` with `PNG.sync.read`, reads the ICNS/ICO headers, and parses `electron-builder.yml`. Assert exact SVG coordinates (`x/y=368`, square `288`, stroke `y=452`, height `120`), the approved paper-gradient endpoint pixels, ink stroke, vermilion center, two SVG shadow layers, a 1024×1024 RGB PNG, `icns` and ICO magic headers, and these packaging values:

```ts
expect(config.mac.icon).toBe("../../resources/brand/onepix-icon.icns");
expect(config.win.icon).toBe("../../resources/brand/onepix-icon.ico");
```

- [ ] **Step 2: Run the contract to verify RED**

Run: `pnpm vitest run tests/contract/brand-icon.contract.test.ts`

Expected: FAIL because the canonical master still has the earlier 224/88 geometry, platform icon files are absent, and Electron Builder has no icon paths.

- [ ] **Step 3: Promote the medium geometry and derive platform assets**

Update the canonical SVG geometry and principal fills to:

```xml
<rect width="1024" height="1024" fill="url(#paper)"/>
<rect y="452" width="1024" height="120" fill="#1B1B19"/>
<rect x="368" y="368" width="288" height="288" fill="#D94B3D"/>
```

Copy the byte-reviewed medium PNG to `onepix-icon-1024.png`. Derive a PNG-backed multi-resolution ICNS containing 32, 64, 128, 256, 512, and 1024 pixel representations and a multi-resolution ICO containing 16, 24, 32, 48, 64, 128, and 256 pixel representations. Configure `mac.icon` and `win.icon` to use the derived files.

- [ ] **Step 4: Run the contract to verify GREEN**

Run: `pnpm vitest run tests/contract/brand-icon.contract.test.ts`

Expected: PASS with exact geometry, color, file-format, and packaging assertions.

### Task 2: Use the canonical mark in the renderer header

**Files:**
- Modify: `apps/desktop/test/renderer-app.test.tsx`
- Modify: `apps/desktop/src/renderer/src/assets.d.ts`
- Modify: `apps/desktop/src/renderer/src/App.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`

**Interfaces:**
- Consumes: `resources/brand/onepix-icon.svg` as a Vite-managed URL import.
- Produces: a decorative `.brand-icon` image inside the existing brand link, with the localized `onePix / 一素` heading unchanged.

- [ ] **Step 1: Write the failing renderer test**

Add a focused assertion after `renderWorkbench()`:

```ts
const brandIcon = document.querySelector<HTMLImageElement>(".brand-icon");
expect(brandIcon).not.toBeNull();
expect(brandIcon?.getAttribute("aria-hidden")).toBe("true");
expect(brandIcon?.getAttribute("alt")).toBe("");
expect(appCss).toMatch(/\.brand-icon\s*\{[^}]*height:\s*20px[^}]*width:\s*20px/s);
```

- [ ] **Step 2: Run the renderer test to verify RED**

Run: `pnpm vitest run apps/desktop/test/renderer-app.test.tsx`

Expected: FAIL because the header still renders the Lucide `Grid2X2` glyph and `.brand-icon` does not exist.

- [ ] **Step 3: Replace the placeholder glyph with the canonical asset**

Declare SVG URL imports in `assets.d.ts`, import the root canonical SVG from `App.tsx`, remove only the `Grid2X2` import, and render:

```tsx
<img alt="" aria-hidden="true" className="brand-icon" src={brandIconUrl} />
```

Replace `.brand svg` styling with an exact 20×20 `.brand-icon` rule. Do not change the brand label, link target, navigation, or localization.

- [ ] **Step 4: Run the renderer test to verify GREEN**

Run: `pnpm vitest run apps/desktop/test/renderer-app.test.tsx`

Expected: PASS.

- [ ] **Step 5: Verify typecheck, desktop build, and focused contracts**

Run:

```bash
pnpm typecheck
pnpm vitest run tests/contract/brand-icon.contract.test.ts apps/desktop/test/renderer-app.test.tsx tests/contract/package-config.test.ts
pnpm --filter @onepix/desktop build
```

Expected: all commands exit 0; the renderer output includes the canonical brand SVG as either a hashed asset or an inlined data URL, and Electron Builder retains the reviewed package boundary.
