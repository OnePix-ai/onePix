import type { RenderRequest, RenderTextMeasurement } from "@onepix/media";
import type { ActiveRenderGrant } from "../protocols/index.js";

export interface RenderCapture {
  readonly hasAlpha: boolean;
  readonly height: number;
  readonly png: ArrayBuffer;
  readonly width: number;
  readonly textMeasurements?: RenderTextMeasurement[];
}

export interface RenderWindowExecutor {
  execute(
    request: RenderRequest,
    grant: ActiveRenderGrant,
    signal: AbortSignal,
  ): Promise<RenderCapture>;
  revoke(grant: ActiveRenderGrant): void;
}
