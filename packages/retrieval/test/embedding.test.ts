import {
  HashedTokenEmbedding,
  validateEmbeddingVector,
} from "@onepix/retrieval";
import { describe, expect, test } from "vitest";

describe("HashedTokenEmbedding", () => {
  test("produces stable L2-normalized DJB2 token-count vectors", async () => {
    const embedding = new HashedTokenEmbedding(4);

    await expect(embedding.embed(["Alpha alpha beta"])).resolves.toEqual([
      [0, 0.894427, 0, 0.447214],
    ]);
    expect(await embedding.embed(["Alpha alpha beta"]))
      .toEqual(await embedding.embed(["Alpha alpha beta"]));
  });

  test("returns frozen zero vectors for empty token sets", async () => {
    const [vector] = await new HashedTokenEmbedding(4).embed(["!!!"]);

    expect(vector).toEqual([0, 0, 0, 0]);
    expect(Object.isFrozen(vector)).toBe(true);
  });

  test("rejects invalid dimensions, non-finite vectors, and cancellation", async () => {
    expect(() => new HashedTokenEmbedding(0)).toThrow("invalid_embedding_dimensions");
    expect(() => validateEmbeddingVector([0, Number.NaN], 2))
      .toThrow("invalid_embedding_vector");

    const controller = new AbortController();
    controller.abort(new DOMException("cancelled", "AbortError"));
    await expect(new HashedTokenEmbedding(4).embed(["alpha"], {
      signal: controller.signal,
    })).rejects.toMatchObject({ name: "AbortError" });
  });
});
