import { describe, expect, it } from "vitest";
import { resourceAttachmentRefSchema } from "../src/resource-attachment.js";
const manifest = "b".repeat(64);
const ref = {
  schema_version: 1,
  id: `resource_file_${manifest}`,
  owner: {
    kind: "skill",
    id: "skill.storyboard",
    scope: {
      kind: "global"
    }
  },
  digest: "a".repeat(64),
  manifest_digest: manifest,
  media_type: "text/markdown",
  byte_length: 280_000
};
describe("controlled immutable resource attachment references", () => {
  it("pins owner, bytes and manifest without accepting paths or claimed authority", () => {
    expect(resourceAttachmentRefSchema.safeParse(ref).success).toBe(true);
    expect(resourceAttachmentRefSchema.safeParse({
      ...ref,
      path: "/private/secret"
    }).success).toBe(false);
    expect(resourceAttachmentRefSchema.safeParse({
      ...ref,
      system_protected: false
    }).success).toBe(false);
    expect(resourceAttachmentRefSchema.safeParse({
      ...ref,
      id: `resource_file_${"c".repeat(64)}`
    }).success).toBe(false);
    expect(resourceAttachmentRefSchema.safeParse({
      ...ref,
      owner: {
        ...ref.owner,
        scope: {
          kind: "project"
        }
      }
    }).success).toBe(false);
  });
  it("rejects oversized or invalid byte lengths before content loading", () => {
    for (const byte_length of [-1, 0.5, 16 * 1_024 * 1_024 + 1, Number.MAX_SAFE_INTEGER]) expect(resourceAttachmentRefSchema.safeParse({
      ...ref,
      byte_length
    }).success).toBe(false);
  });
});
