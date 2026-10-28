import { expect, it } from "vitest";
import { productionTemplateDefinitions } from "../../../../resources/template-sources/catalog.js";
import { packagedStyleProfile } from "../../../../packages/node-engine/src/internal/utility/resources/packaged-style-profile.js";
import { packagedStyleAssets } from "../../../../packages/node-engine/src/internal/utility/resources/packaged-style-assets.js";
import { curatedStyleExamples } from "../../../../packages/node-engine/src/internal/utility/resources/curated-style-examples.js";

it("does not inject a decorative rule into any packaged layout", () => {
  for (const definition of productionTemplateDefinitions) {
    const { layout } = packagedStyleAssets(packagedStyleProfile(definition, definition.summary));
    expect(layout.spec.decorations, definition.id).toEqual([]);
  }
});

it("keeps curated layouts without synthetic rules or misleading accent-line copy", () => {
  for (const example of curatedStyleExamples()) {
    expect(example.layout.spec.decorations, example.id).toEqual([]);
    expect(example.summary).not.toContain("强调线");
  }
});
