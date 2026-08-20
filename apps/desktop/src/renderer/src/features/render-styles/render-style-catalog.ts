import type { TemplateSummary } from "@onepix/contracts";
import {
  defaultRenderStyleIntent,
  defaultRenderStyleSpec,
  renderStyleIntentSchema,
  renderStyleSpecSchema,
  type RenderStyleIntentV2,
  type RenderStyleRecordV2,
  type RenderStyleSpecV2,
} from "@onepix/domain";

export type RenderStyleCatalogItem = SystemRenderStyleCatalogItem |
  CustomRenderStyleCatalogItem;

interface CatalogItemBase {
  readonly description: string;
  readonly intent: RenderStyleIntentV2;
  readonly key: string;
  readonly name: string;
  readonly searchText: string;
  readonly spec: RenderStyleSpecV2;
  readonly template?: TemplateSummary;
}

export interface SystemRenderStyleCatalogItem extends CatalogItemBase {
  readonly source: "system";
  readonly template: TemplateSummary;
}

export interface CustomRenderStyleCatalogItem extends CatalogItemBase {
  readonly record: RenderStyleRecordV2;
  readonly source: "custom";
}

export function createRenderStyleCatalog(
  builtins: readonly TemplateSummary[],
  managed: readonly RenderStyleRecordV2[],
): readonly RenderStyleCatalogItem[] {
  const visible = builtins.filter(({ hidden }) => !hidden);
  const system = visible.map((template): SystemRenderStyleCatalogItem => {
    const defaults = renderStyleDefaultsFromTemplateMetadata(template);
    return {
      description: template.agentMetadata.summary,
      intent: defaults.intent,
      key: `system:${bundleKey(template)}`,
      name: template.displayName,
      searchText: searchText([
        template.displayName,
        template.agentMetadata.summary,
        ...template.agentMetadata.tags,
        ...template.agentMetadata.visualTraits,
      ]),
      source: "system",
      spec: defaults.spec,
      template,
    };
  });
  const custom = managed.map((record): CustomRenderStyleCatalogItem => {
    const template = templateForRecord(record, visible);
    return {
      description: record.description,
      intent: record.intent,
      key: `custom:${record.render_style_id}`,
      name: record.display_name,
      record,
      searchText: searchText([
        record.display_name,
        record.description,
        record.intent.content_focus,
        ...record.intent.moods,
        ...record.intent.use_cases,
      ]),
      source: "custom",
      spec: record.spec,
      ...(template === undefined ? {} : { template }),
    };
  });
  return Object.freeze([...system, ...custom].sort((left, right) =>
    sourceOrder(left.source) - sourceOrder(right.source) ||
    compareText(left.name.normalize("NFKC"), right.name.normalize("NFKC")) ||
    compareText(left.key, right.key)
  ));
}

export function renderStyleDefaultsFromTemplateMetadata(
  template: TemplateSummary,
): { readonly intent: RenderStyleIntentV2; readonly spec: RenderStyleSpecV2 } {
  const values = [
    ...template.agentMetadata.tags,
    ...template.agentMetadata.visualTraits,
  ].map((value) => value.normalize("NFKC").toLocaleLowerCase("und"));
  const includes = (...terms: readonly string[]): boolean =>
    values.some((value) => terms.some((term) => value.includes(term)));
  const accent = values.flatMap((value) => {
    const match = /^accent:(#[0-9a-f]{6})$/u.exec(value);
    return match?.[1] === undefined ? [] : [match[1].toUpperCase()];
  })[0] ?? defaultRenderStyleSpec.colors.accent;
  const dark = includes("dark", "black", "neon", "console", "cinematic", "film");
  const density = includes("minimal", "full-bleed", "open-grid", "wellness", "horizon")
    ? "spacious" as const
    : includes("grid", "stack", "caption", "long-read", "column", "panel")
    ? "compact" as const
    : "balanced" as const;
  const textAlign = includes("centerline", "quote-center", "type-island")
    ? "center" as const
    : "left" as const;
  const moods: RenderStyleIntentV2["moods"][number][] = [];
  const addMood = (mood: RenderStyleIntentV2["moods"][number]): void => {
    if (!moods.includes(mood) && moods.length < 4) moods.push(mood);
  };
  for (const mood of [
    "calm", "energetic", "editorial", "natural", "playful",
    "premium", "technical", "warm", "bold", "minimal",
  ] as const) {
    if (includes(mood)) addMood(mood);
  }
  if (includes("wellness", "healing")) addMood("calm");
  if (includes("illustration", "satire", "cartoon")) addMood("playful");
  if (includes("technology", "console")) addMood("technical");
  if (includes("gallery", "fashion", "elegant")) addMood("premium");
  if (includes("high-contrast", "high-chroma", "type-led")) addMood("bold");
  const useCases = template.agentMetadata.tags.filter((value) =>
    !["onepix", "production", "image", "video", "static", "hidden"]
      .includes(value.toLocaleLowerCase("und")) &&
    /^[\p{L}\p{N}][\p{L}\p{N}._ -]{0,47}$/u.test(value)
  ).slice(0, 8);
  return Object.freeze({
    intent: renderStyleIntentSchema.parse({
      content_focus: template.category === "static" ||
          includes("reading", "long-form", "excerpt", "quote")
        ? "text"
        : template.category === "image" || template.category === "video"
        ? "visual"
        : defaultRenderStyleIntent.content_focus,
      moods,
      use_cases: useCases,
    }),
    spec: renderStyleSpecSchema.parse({
      ...defaultRenderStyleSpec,
      colors: dark
        ? { accent, ink: "#F7F7F7", muted: "#A8A8A8", surface: "#151515" }
        : { ...defaultRenderStyleSpec.colors, accent },
      composition: { density, text_align: textAlign },
      media: {
        corner_radius_px: includes("card", "glass", "object-map") ? 18 : 0,
        fit: includes("book", "excerpt", "line-art") ? "contain" : "cover",
        position: includes("bottom") ? "bottom" : includes("top") ? "top" : "center",
      },
      typography: {
        ...defaultRenderStyleSpec.typography,
        letter_spacing_em: includes("elegant", "fashion") ? 0.04 : 0,
        title_size_px: includes("type-block", "type-led") ? 88 : 72,
        title_weight: includes("type-block", "type-led", "high-contrast") ? 800 : 700,
      },
    }),
  });
}

export function filterRenderStyleCatalog(
  items: readonly RenderStyleCatalogItem[],
  query: string,
  source: "all" | RenderStyleCatalogItem["source"],
  category: "all" | TemplateSummary["category"] = "all",
  canvas: "all" | string = "all",
): readonly RenderStyleCatalogItem[] {
  const term = query.trim().normalize("NFKC").toLocaleLowerCase("und");
  return items.filter((item) =>
    (source === "all" || item.source === source) &&
    (category === "all" || item.template?.category === category) &&
    (canvas === "all" || item.template !== undefined &&
      renderStyleCanvasKey(item.template) === canvas) &&
    (term === "" || item.searchText.includes(term))
  );
}

export function renderStyleCanvasKey(
  template: Pick<TemplateSummary, "canvas">,
): string {
  return `${template.canvas.width}x${template.canvas.height}`;
}

function templateForRecord(
  record: RenderStyleRecordV2,
  builtins: readonly TemplateSummary[],
): TemplateSummary | undefined {
  const base = builtins.find(({ id, version, digest }) =>
    id === record.base_bundle.id && version === record.base_bundle.version &&
    digest === record.base_bundle.digest
  );
  return base === undefined ? undefined : {
    ...base,
    ...record.bundle,
    displayName: record.display_name,
    hidden: false,
  };
}

function bundleKey(bundle: Pick<TemplateSummary, "digest" | "id" | "version">): string {
  return JSON.stringify([bundle.id, bundle.version, bundle.digest]);
}

function searchText(values: readonly string[]): string {
  return values.join("\n").normalize("NFKC").toLocaleLowerCase("und");
}

function sourceOrder(source: RenderStyleCatalogItem["source"]): number {
  return source === "system" ? 0 : 1;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
