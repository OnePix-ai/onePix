import { renderTextMeasurementSchema, type RenderTextMeasurement } from "@onepix/media";
import type { PreparedStyleTextPlane } from "@onepix/resources/node";

/** Checks layout evidence from the host; receipt authentication is the caller's responsibility. */
export function validateStyleTextMeasurement(
  plane: Pick<PreparedStyleTextPlane, "role" | "content" | "region" | "safe_area" | "max_lines">,
  rawMeasurement: unknown,
): { readonly bounds: RenderTextMeasurement["bounds"]; readonly line_count: number } {
  const measurement = renderTextMeasurementSchema.parse(rawMeasurement);
  if (measurement.field !== plane.role || measurement.content !== plane.content) {
    throw new TypeError("Style measurement does not bind the requested text");
  }
  if (!measurement.visible || measurement.overflow || !measurement.font.ready) {
    throw new TypeError("Style text is invisible, clipped or its font is not ready");
  }
  const bounds = measurement.bounds.filter(rect => rect.height > 0);
  if (!bounds.some(rect => rect.width > 0)) throw new TypeError("Style text has no visible layout bounds");
  if (bounds.some(rect => !contains(plane.region, rect))) throw new TypeError("Style text exceeds its resolved region");
  if (bounds.some(rect => !contains(plane.safe_area, rect))) throw new TypeError("Style text exceeds its safe area");
  // Generated planes are plain horizontal text with one font style. A Range may
  // split a row into multiple bidi/whitespace fragments; count coincident rows.
  // Zero-width newline fragments still carry the height of an empty visual row.
  const rows: Array<{ y: number; height: number }> = [];
  for (const rect of [...bounds].sort((a, b) => a.y - b.y)) {
    if (!rows.some(row => Math.abs(row.y - rect.y) <= 1 && Math.abs(row.height - rect.height) <= 1)) {
      rows.push({ y: rect.y, height: rect.height });
    }
  }
  if (rows.length > plane.max_lines) throw new TypeError("Style text exceeds its allowed line count");
  return { bounds: measurement.bounds, line_count: rows.length };
}

function contains(outer: RenderTextMeasurement["box"], inner: RenderTextMeasurement["box"]): boolean {
  // Match the actual host's one-pixel integer client-geometry rounding boundary.
  return inner.x >= outer.x - 1 && inner.y >= outer.y - 1 &&
    inner.x + inner.width <= outer.x + outer.width + 1 &&
    inner.y + inner.height <= outer.y + outer.height + 1;
}
