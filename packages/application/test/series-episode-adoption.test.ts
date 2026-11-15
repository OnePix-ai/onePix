import { expect, it } from "vitest";
import * as application from "@onepix/application";
import type { SeriesDeliveryV1 } from "@onepix/application";

const rootId = "task_series_root";
const reference = (task_id: string) => ({
  schema_version: 1, task_id, id: `res_${"a".repeat(26)}`, digest: "a".repeat(64),
});

function episode(episode_id: string, task_id: string, digest: string): SeriesDeliveryV1["episodes"][number] {
  return application.seriesEpisodeDeliverySchema.parse({
    episode_id, node_id: `episode_${episode_id}`, task_id, status: "succeeded",
    output: {
      final_video: {schema_version: 1, task_id, id: `art_${"v".repeat(26)}`, kind: "video", digest: digest.repeat(64)},
      thumbnail: {schema_version: 1, task_id, id: `art_${"t".repeat(26)}`, kind: "image", digest: "b".repeat(64)},
      publication: reference(task_id), assessment: reference(task_id), project_publication: reference(task_id),
    },
  });
}

it("replaces exactly the confirmed episode while retaining the existing output of every sibling", async () => {
  const first = episode("one", "task_series_one", "c");
  const second = episode("two", "task_series_two", "d");
  const baseline = await application.deriveSeriesDelivery({
    schema_version: 1, task_id: rootId, series_id: "series_demo", requested_episode_ids: ["one", "two"],
    shared_assets: [], journal: reference(rootId), manifest: reference(rootId),
    root_publication: {status: "published", receipt: reference(rootId)}, product_acceptance: "passed",
    episodes: [first, second],
  });
  const replacement = episode("one", "task_series_one_revision", "e");

  const adopted = await application.adoptSeriesEpisodeDelivery(baseline, first, replacement);
  expect(adopted.episodes).toEqual([replacement, second]);
  expect(adopted.product_acceptance).toBe("stale");
  expect(adopted.journal).toEqual(baseline.journal);
  expect(adopted.root_publication).toEqual(baseline.root_publication);
  expect(baseline.episodes).toEqual([first, second]);
  await expect(application.adoptSeriesEpisodeDelivery(adopted, first, replacement)).rejects.toThrow("series_adoption_base_changed");
  await expect(application.adoptSeriesEpisodeDelivery(baseline, first, {...replacement, node_id: second.node_id})).rejects.toThrow("series_adoption_episode_scope");
});
