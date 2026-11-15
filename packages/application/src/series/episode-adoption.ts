import { canonicalCreationValue } from "../creation/canonical-value.js";
import { deriveSeriesDelivery, seriesEpisodeDeliverySchema, type SeriesDeliveryV1 } from "./delivery.js";

type Episode = SeriesDeliveryV1["episodes"][number];

/** Apply a single approved replacement to the exact episode captured at submission. */
export async function adoptSeriesEpisodeDelivery(delivery: SeriesDeliveryV1, expected: Episode, raw: Episode): Promise<SeriesDeliveryV1> {
  const episode = seriesEpisodeDeliverySchema.parse(raw);
  if (episode.episode_id !== expected.episode_id || episode.node_id !== expected.node_id ||
      episode.status !== "succeeded" || !episode.output?.project_publication) {
    throw Error("series_adoption_episode_scope");
  }
  const previous = delivery.episodes.find(row => row.episode_id === episode.episode_id);
  if (!previous || canonicalCreationValue(previous) !== canonicalCreationValue(expected)) throw Error("series_adoption_base_changed");
  const {digest: _digest, status: _status, assessment: _assessment, ...body} = delivery;
  return deriveSeriesDelivery({
    ...body,
    episodes: body.episodes.map(row => row.episode_id === episode.episode_id ? episode : row),
    product_acceptance: body.product_acceptance === "unassessed" ? "unassessed" : "stale",
  });
}
