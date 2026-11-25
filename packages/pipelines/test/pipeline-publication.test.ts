import { expect, it } from "vitest";
import { creationFixture } from "../../domain/test/creation-fixture.js";
import { normalizedProbeSchema } from "@onepix/media";
import { matchesAuthoredPublication } from "../src/pipeline-publication.js";

it("checks a delivered rate and duration against the saved override while retaining the original work", () => {
  const document = creationFixture();
  const { width, height, duration_frames, fps } = document.brief.output;
  const frames = Math.ceil(duration_frames * fps.denominator * 24 / fps.numerator);
  const probe = normalizedProbeSchema.parse({
    format: { format_name: "mov,mp4", duration: frames / 24 },
    streams: [{ codec_type: "video", codec_name: "h264", pixel_format: "yuv420p", width, height, r_frame_rate: "24/1" }],
  });
  const delivered = { ...document, delivery_fps: { numerator: 24, denominator: 1 } };
  expect(matchesAuthoredPublication(delivered, delivered, probe)).toBe(true);
  expect(matchesAuthoredPublication(document, document, probe)).toBe(false);
  expect(matchesAuthoredPublication(document, delivered, probe)).toBe(false);
});
