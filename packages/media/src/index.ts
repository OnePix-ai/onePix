export const mediaPackageVersion = 1 as const;
export {
  m3DiagnosticCodeSchema,
  m3DiagnosticSchema,
  type M3Diagnostic,
  type M3DiagnosticCode,
} from "./contracts/diagnostic.js";
export { imageSummarySchema, type ImageSummary } from "./contracts/image.js";
export { m3Limits } from "./contracts/policy.js";
export {
  renderBundleIdentitySchema,
  renderCanvasSchema,
  renderImageSummarySchema,
  renderRequestSchema,
  renderResultSchema,
  type RenderBundleIdentity,
  type RenderCanvas,
  type RenderRequest,
  type RenderResult,
} from "./contracts/render.js";
