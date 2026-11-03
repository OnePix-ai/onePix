import type { RenderTextMeasurement } from "@onepix/media";

export function parseMeasuredFields(
  value: unknown,
  parameters: Readonly<Record<string, boolean | number | string>>,
): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 8 || new Set(value).size !== value.length) {
    throw new TypeError("Measured text fields are invalid");
  }
  const fields: string[] = [];
  for (const field of value) {
    if (typeof field !== "string" || !/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/u.test(field)) {
      throw new TypeError("Measured text field name is invalid");
    }
    const content = parameters[field];
    if (typeof content !== "string" || content.length === 0 || content.length > 20_000) {
      throw new TypeError("Measured text field must bind an explicit string");
    }
    fields.push(field);
  }
  return Object.freeze(fields);
}

/** Called only after fonts, media and layout are ready in the isolated host. */
export function measureTextFields(
  shadow: ShadowRoot,
  fields: readonly string[],
  parameters: Readonly<Record<string, boolean | number | string>>,
  canvas: { readonly width: number; readonly height: number },
): RenderTextMeasurement[] {
  const targets = [...shadow.querySelectorAll("[data-onepix-field]")];
  return fields.map((field) => {
    const matches = targets.filter((element) => element.getAttribute("data-onepix-field") === field);
    const element = matches[0];
    if (matches.length !== 1 || !(element instanceof HTMLElement) || element.textContent !== parameters[field]) {
      throw new TypeError("Measured text field must have exactly one unchanged bound target");
    }
    const measure = () => measureTextField(element, field, canvas);
    let measured = measure();
    const fitPolicy = element.getAttribute("data-onepix-fit");
    if (fitPolicy !== null) {
      const minSize = Number(element.getAttribute("data-onepix-fit-min-size"));
      const maxLines = Number(element.getAttribute("data-onepix-fit-max-lines"));
      const originalSize = measured.font.size_px;
      const basis = element.getAttribute("data-onepix-fit-basis") ?? "width";
      const referenceSize = basis === "short-edge" ? Math.min(canvas.width, canvas.height) : canvas.width;
      // This policy belongs to controlled caption planes, and can only reduce
      // their glyph size within the compiler's bounded readable range.
      if (field !== "caption" || fitPolicy !== "caption-font-1" || !["width", "short-edge"].includes(basis) ||
          !Number.isInteger(originalSize) || originalSize < 1 || originalSize > 256 ||
          !Number.isInteger(minSize) || minSize < Math.min(originalSize, Math.max(Math.ceil(originalSize / 2), Math.ceil(24 * referenceSize / 1080))) || minSize > originalSize ||
          !Number.isInteger(maxLines) || maxLines < 1 || maxLines > 8) {
        throw new TypeError("Measured caption fit policy is invalid");
      }
      for (let size = originalSize - 1; size >= minSize && (measured.overflow || lineCount(measured.bounds) > maxLines); size -= 1) {
        element.style.fontSize = `${size}px`;
        measured = measure();
      }
    }
    return measured;
  });
}

function lineCount(bounds: RenderTextMeasurement["bounds"]): number {
  const rows: RenderTextMeasurement["box"][] = [];
  for (const rect of bounds.filter(rect => rect.height > 0)) {
    if (!rows.some(row => Math.abs(row.y - rect.y) <= 1 && Math.abs(row.height - rect.height) <= 1)) rows.push(rect);
  }
  return rows.length;
}

function measureTextField(
  element: HTMLElement,
  field: string,
  canvas: { readonly width: number; readonly height: number },
): RenderTextMeasurement {
  const content = element.textContent ?? "";
  const style = getComputedStyle(element);
  const range = document.createRange();
  range.selectNodeContents(element);
  const bounds = [...range.getClientRects()].map(rectangle);
  if (bounds.length > 256) throw new TypeError("Measured text exceeds the layout evidence limit");
  const box = rectangle(element.getBoundingClientRect());
  let visible = bounds.some((rect) => rect.width > 0 && rect.height > 0);
  let overflow = bounds.some((rect) => outside(rect, { x: 0, y: 0, ...canvas }, true, true));
  for (let owner: HTMLElement | null = element; owner !== null; owner = owner.parentElement) {
    const computed = getComputedStyle(owner);
    if (computed.display === "none" || computed.visibility !== "visible" ||
        computed.contentVisibility === "hidden" || Number(computed.opacity) === 0) {
      visible = false;
    }
    const clipsX = clips(computed.overflowX);
    const clipsY = clips(computed.overflowY);
    if (clipsX || clipsY) {
      const frame = rectangle(owner.getBoundingClientRect());
      // client geometry excludes borders and scrollbars from the clipping area.
      const clip = {
        x: frame.x + owner.clientLeft, y: frame.y + owner.clientTop,
        width: owner.clientWidth, height: owner.clientHeight,
      };
      if (bounds.some((rect) => outside(rect, clip, clipsX, clipsY))) overflow = true;
    }
  }
  return {
    field, content, bounds, box,
    font: {
      family: style.fontFamily,
      size_px: Number.parseFloat(style.fontSize),
      weight: style.fontWeight,
      // Loaded CSS faces are observed here; fallback glyph coverage is not inferred.
      ready: document.fonts.status === "loaded" && document.fonts.check(
        style.font || `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`, content,
      ),
    },
    visible, overflow,
  };
}

function rectangle(rect: DOMRect): RenderTextMeasurement["box"] {
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

function clips(overflow: string): boolean {
  return overflow === "hidden" || overflow === "clip" || overflow === "scroll" || overflow === "auto";
}

function outside(
  rect: RenderTextMeasurement["box"],
  frame: RenderTextMeasurement["box"],
  horizontal: boolean,
  vertical: boolean,
): boolean {
  // Chromium's integer client geometry can round a subpixel layout by one pixel.
  return (horizontal && (rect.x < frame.x - 1 || rect.x + rect.width > frame.x + frame.width + 1)) ||
    (vertical && (rect.y < frame.y - 1 || rect.y + rect.height > frame.y + frame.height + 1));
}
