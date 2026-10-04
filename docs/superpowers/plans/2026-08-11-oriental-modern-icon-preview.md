# Oriental Modern Icon Preview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Produce a non-destructive SVG and 1024×1024 PNG preview of the approved onePix / 一素 icon geometry with an oriental-modern paper, ink, vermilion, and restrained-shadow treatment.

**Architecture:** Preserve the canonical 1024-unit geometry exactly and create a sibling preview asset rather than replacing production files. The SVG is the editable design source; a deterministic Pillow render mirrors the approved gradients and shadow parameters for a pixel-exact preview that can be visually reviewed before promotion.

**Tech Stack:** SVG 1.1 filters and gradients, Python Pillow for deterministic rasterization, local image inspection.

## Global Constraints

- Product-facing naming remains exactly `onePix` and `一素`.
- The center pixel remains exactly 288×288 at x/y 368.
- The horizontal stroke remains exactly 1024×120 at y 452.
- The current `onepix-icon.svg`, PNG, ICNS, ICO, Electron Builder configuration, and renderer integration are not modified in this preview task.
- The preview uses warm paper gray, near-black ink, vermilion red, a subtle vertical paper gradient, and shadow only on the center pixel.

---

### Task 1: Create and validate the oriental-modern preview

**Files:**
- Create: `resources/brand/onepix-icon-oriental-modern.svg`
- Create: `resources/brand/onepix-icon-oriental-modern-1024.png`

**Interfaces:**
- Consumes: the approved geometry from `resources/brand/onepix-icon.svg`.
- Produces: one editable SVG source and one visually equivalent 1024×1024 RGB PNG preview.

- [ ] **Step 1: Create the SVG design source**

Use a background gradient from `#DED9D0` to `#D1CAC0`, the ink stroke `#1B1B19`, and the vermilion center `#D94B3D`. Apply only these two shadows to the center square:

```xml
<feDropShadow dx="0" dy="16" stdDeviation="18" flood-color="#5B3029" flood-opacity="0.20"/>
<feDropShadow dx="0" dy="3" stdDeviation="4" flood-color="#3A221E" flood-opacity="0.18"/>
```

Overlay a top-to-transparent white highlight within the upper 72 units of the center square. Do not round any corners or add shadow to the horizontal stroke.

- [ ] **Step 2: Render the 1024 PNG deterministically**

Use Pillow to draw the exact vertical background gradient, solid ink stroke, two blurred/offset shadow masks, flat `#D94B3D` center square, and a 72-pixel fading white highlight. Save an optimized RGB PNG without changing the 1024×1024 canvas.

- [ ] **Step 3: Verify geometry and file integrity**

Run a Pillow assertion script that verifies the PNG is RGB 1024×1024, samples the stroke outside the shadow as `#1B1B19`, confirms the center is vermilion-dominant, and confirms the SVG contains x/y 368, square 288, stroke y 452, and height 120. Run `file` on both assets and `git diff --check`.

- [ ] **Step 4: Inspect the preview visually**

Open the PNG at original detail and confirm: the shadow is visible but restrained, the horizontal stroke remains visually flat, the red square stays centered, the gradient does not read as gloss, and the mark remains recognizable when mentally reduced to the renderer's 20-pixel header size.

- [ ] **Step 5: Present for approval without promoting it**

Display the preview and link both files. Keep all canonical application assets unchanged until the user explicitly approves promotion.
