import { z } from "zod";

const fieldSchema = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/u);

/** The only font diagnostic allowed to cross the render bridge. Never include authored text. */
export const missingGlyphMessage = "Missing glyph in the selected fonts. Choose another font or change the text.";

export const renderTextFieldsSchema = z.array(fieldSchema).max(8)
  .refine((fields) => new Set(fields).size === fields.length, "Measured fields must be unique");

const layoutRectSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().nonnegative(),
  height: z.number().finite().nonnegative(),
}).strict();

/** DOM Range fragments after stable layout; these are neither a line count nor per-glyph ink bounds. */
export const renderTextMeasurementSchema = z.object({
  field: fieldSchema,
  content: z.string().min(1).max(20_000),
  bounds: z.array(layoutRectSchema).max(256),
  box: layoutRectSchema,
  font: z.object({
    family: z.string().min(1).max(2048),
    size_px: z.number().finite().nonnegative(),
    weight: z.string().min(1).max(32),
    ready: z.boolean(),
  }).strict(),
  visible: z.boolean(),
  overflow: z.boolean(),
}).strict();

export const renderTextMeasurementsSchema = z.array(renderTextMeasurementSchema).max(8);
export type RenderTextMeasurement = z.infer<typeof renderTextMeasurementSchema>;

export function parseRenderTextMeasurements(
  request: {
    readonly measure_text?: readonly string[] | undefined;
    readonly parameters: Readonly<Record<string, unknown>>;
  },
  value: unknown,
): RenderTextMeasurement[] | undefined {
  const fields = renderTextFieldsSchema.parse(request.measure_text ?? []);
  if (fields.length === 0 && value === undefined) return undefined;
  const measurements = renderTextMeasurementsSchema.parse(value);
  if (measurements.length !== fields.length) {
    throw new TypeError("Render text measurement fields do not match the request");
  }
  for (const [index, measurement] of measurements.entries()) {
    if (measurement.field !== fields[index] ||
        typeof request.parameters[measurement.field] !== "string" ||
        measurement.content !== request.parameters[measurement.field]) {
      throw new TypeError("Render text measurement binding does not match the request");
    }
  }
  return measurements;
}
