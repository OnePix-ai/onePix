export type ProductionTemplateCategory = "image" | "static" | "video";
export type ProductionTemplateInput = "image" | "video";

export interface ProductionTemplateParameter {
  readonly default: boolean | number | string;
  readonly type: "boolean" | "integer" | "number" | "string";
}

export interface ProductionTemplateDefinition {
  readonly accent: string;
  readonly canvas: {
    readonly height: number;
    readonly width: number;
  };
  readonly category: ProductionTemplateCategory;
  readonly compatibleInputs: readonly ProductionTemplateInput[];
  readonly compatibilityParameters: Readonly<Record<string, ProductionTemplateParameter>>;
  readonly composition: string;
  readonly displayNames: {
    readonly "en-US": string;
    readonly "zh-CN": string;
  };
  readonly hidden: boolean;
  readonly id: string;
  readonly image: string;
  readonly parameters: Readonly<Record<string, ProductionTemplateParameter>>;
  readonly summary: string;
  readonly variant: string;
  readonly visualTraits: readonly string[];
}

export const productionTemplateCatalog = Object.freeze([
  ["onepix.1080x1080.image-minimal-framed", "minimal-framed"],
  ["onepix.1080x1920.asset-default", "asset-default"],
  ["onepix.1080x1920.image-blur-card", "glass-editorial"],
  ["onepix.1080x1920.image-book", "book-notes"],
  ["onepix.1080x1920.image-cartoon", "graphic-story"],
  ["onepix.1080x1920.image-default", "editorial-default"],
  ["onepix.1080x1920.image-elegant", "gallery-elegant"],
  ["onepix.1080x1920.image-excerpt", "excerpt-focus"],
  ["onepix.1080x1920.image-fashion-vintage", "fashion-archive"],
  ["onepix.1080x1920.image-full", "full-bleed-caption"],
  ["onepix.1080x1920.image-healing", "wellness-light"],
  ["onepix.1080x1920.image-health-preservation", "health-column"],
  ["onepix.1080x1920.image-life-insights", "insight-dark"],
  ["onepix.1080x1920.image-life-insights-light", "insight-light"],
  ["onepix.1080x1920.image-long-text", "long-read"],
  ["onepix.1080x1920.image-modern", "modern-grid"],
  ["onepix.1080x1920.image-neon", "neon-poster"],
  ["onepix.1080x1920.image-psychology-card", "psychology-card"],
  ["onepix.1080x1920.image-purple", "violet-accent"],
  ["onepix.1080x1920.image-satirical-cartoon", "satirical-panel"],
  ["onepix.1080x1920.image-simple-black", "black-type"],
  ["onepix.1080x1920.image-simple-line-drawing", "line-drawing"],
  ["onepix.1080x1920.static-default", "static-quote"],
  ["onepix.1080x1920.static-excerpt", "static-excerpt"],
  ["onepix.1080x1920.video-default", "video-caption"],
  ["onepix.1080x1920.video-healing", "video-wellness"],
  ["onepix.1920x1080.image-book", "landscape-book"],
  ["onepix.1920x1080.image-film", "film-still"],
  ["onepix.1920x1080.image-full", "landscape-full"],
  ["onepix.1920x1080.image-ultrawide-minimal", "ultrawide-minimal"],
  ["onepix.1920x1080.image-wide-darktech", "wide-technology"],
] as const);

const squareCanvas = Object.freeze({ height: 1080, width: 1080 });
const portraitCanvas = Object.freeze({ height: 1920, width: 1080 });
const landscapeCanvas = Object.freeze({ height: 1080, width: 1920 });

const stringParameter = (value: string): ProductionTemplateParameter =>
  Object.freeze({ default: value, type: "string" });
const numberParameter = (value: number): ProductionTemplateParameter =>
  Object.freeze({ default: value, type: "number" });

const commonParameters = Object.freeze({
  author: stringParameter("@onePix"),
  brand: stringParameter("onePix"),
  describe: stringParameter("Agent-ready visual storytelling"),
  index: stringParameter("01"),
  text: stringParameter("把素材、节奏与观点整理成一段清晰而可传递的视觉叙事。"),
  title: stringParameter("让每一帧，都有明确的表达"),
});

const authorBrandParameters = Object.freeze({
  author: stringParameter("@onePix"),
  brand: stringParameter("onePix"),
  describe: stringParameter("Agent-ready visual storytelling"),
});
const authorParameter = Object.freeze({ author: stringParameter("@onePix") });
const signatureParameter = Object.freeze({ signature: stringParameter("@onePix") });
const excerptParameters = Object.freeze({
  author: stringParameter("onePix"),
  signature: stringParameter("@onePix"),
});

interface DefinitionInput {
  readonly accent: string;
  readonly canvas: ProductionTemplateDefinition["canvas"];
  readonly category: ProductionTemplateCategory;
  readonly compatibilityParameters?: Readonly<Record<string, ProductionTemplateParameter>>;
  readonly composition: string;
  readonly en: string;
  readonly hidden?: boolean;
  readonly id: string;
  readonly image: string;
  readonly summary: string;
  readonly traits: readonly string[];
  readonly variant: string;
  readonly zh: string;
}

function define(input: DefinitionInput): ProductionTemplateDefinition {
  const compatibilityParameters = Object.freeze({
    ...(input.compatibilityParameters ?? {}),
  });
  const renderedCompatibilityParameters = Object.fromEntries(
    Object.entries(compatibilityParameters).filter(([name]) =>
      Object.hasOwn(commonParameters, name)
    ),
  );
  return Object.freeze({
    accent: input.accent,
    canvas: input.canvas,
    category: input.category,
    compatibleInputs: Object.freeze(
      input.category === "image" ? ["image" as const] : [],
    ),
    compatibilityParameters,
    composition: input.composition,
    displayNames: Object.freeze({
      "en-US": input.en,
      "zh-CN": input.zh,
    }),
    hidden: input.hidden ?? false,
    id: input.id,
    image: input.image,
    parameters: Object.freeze({
      ...commonParameters,
      ...renderedCompatibilityParameters,
    }),
    summary: input.summary,
    variant: input.variant,
    visualTraits: Object.freeze([
      `composition:${input.composition}`,
      `accent:${input.accent}`,
      ...input.traits,
    ]),
  });
}

export const productionTemplateDefinitions: readonly ProductionTemplateDefinition[] = Object.freeze([
  define({
    accent: "#ee6758",
    canvas: squareCanvas,
    category: "image",
    composition: "square-offset-frame",
    en: "Quiet Frame",
    id: "onepix.1080x1080.image-minimal-framed",
    image: "contemporary-chinese-city-detail-4x5.webp",
    summary: "留白方形画框 / A bright square editorial frame with measured negative space.",
    traits: ["square", "minimal", "offset-border"],
    variant: "minimal-framed",
    zh: "留白画框",
  }),
  define({
    accent: "#00a47a",
    canvas: portraitCanvas,
    category: "image",
    composition: "portrait-asset-stage",
    en: "Asset Composer",
    hidden: true,
    id: "onepix.1080x1920.asset-default",
    image: "modern-technology-workspace-16x9.webp",
    summary: "素材编排底板 / A hidden staging layout for image and video assets.",
    traits: ["hidden", "asset-first", "dual-input"],
    variant: "asset-default",
    zh: "素材编排",
  }),
  define({
    accent: "#ed6a5a",
    canvas: portraitCanvas,
    category: "image",
    compatibilityParameters: authorBrandParameters,
    composition: "glass-card-overlap",
    en: "Glass Editorial",
    id: "onepix.1080x1920.image-blur-card",
    image: "daylight-portrait-4x5.webp",
    summary: "通透人物社论 / A crisp portrait paired with a restrained translucent editorial card.",
    traits: ["portrait", "translucent-panel", "asymmetric"],
    variant: "glass-editorial",
    zh: "玻璃社论",
  }),
  define({
    accent: "#16866f",
    canvas: portraitCanvas,
    category: "image",
    compatibilityParameters: Object.freeze({
      author: stringParameter("@onePix"),
      subtitle: stringParameter("作者"),
    }),
    composition: "book-margin-notes",
    en: "Book Notes",
    id: "onepix.1080x1920.image-book",
    image: "quiet-home-reading-4x5.webp",
    summary: "书页边注 / A reading-led page with generous margins and note-like hierarchy.",
    traits: ["reading", "margin-notes", "paper-rhythm"],
    variant: "book-notes",
    zh: "书页札记",
  }),
  define({
    accent: "#e85d4a",
    canvas: portraitCanvas,
    category: "image",
    composition: "graphic-story-panels",
    en: "Graphic Story",
    id: "onepix.1080x1920.image-cartoon",
    image: "hand-drawn-social-satire-16x9.webp",
    summary: "图像叙事分镜 / A graphic panel rhythm for illustrated stories.",
    traits: ["illustration", "panel-grid", "narrative"],
    variant: "graphic-story",
    zh: "图像故事",
  }),
  define({
    accent: "#f06b5a",
    canvas: portraitCanvas,
    category: "image",
    compatibilityParameters: authorBrandParameters,
    composition: "editorial-split-lead",
    en: "Luminous Editorial",
    id: "onepix.1080x1920.image-default",
    image: "contemporary-chinese-city-detail-4x5.webp",
    summary: "微光城市社论 / A flexible lead-image layout for everyday visual stories.",
    traits: ["city", "split-grid", "lead-story"],
    variant: "editorial-default",
    zh: "微光社论",
  }),
  define({
    accent: "#18886e",
    canvas: portraitCanvas,
    category: "image",
    composition: "gallery-vertical-rail",
    en: "Elegant Gallery",
    id: "onepix.1080x1920.image-elegant",
    image: "botanical-close-up-4x5.webp",
    summary: "雅致植物展廊 / A vertical gallery rail with refined botanical detail.",
    traits: ["gallery", "botanical", "vertical-rail"],
    variant: "gallery-elegant",
    zh: "雅致展廊",
  }),
  define({
    accent: "#e95e53",
    canvas: portraitCanvas,
    category: "image",
    compatibilityParameters: excerptParameters,
    composition: "excerpt-side-rule",
    en: "Excerpt Focus",
    id: "onepix.1080x1920.image-excerpt",
    image: "daylight-portrait-4x5.webp",
    summary: "摘录侧栏聚焦 / A portrait excerpt anchored by a precise side rule.",
    traits: ["excerpt", "portrait", "side-rule"],
    variant: "excerpt-focus",
    zh: "摘录聚焦",
  }),
  define({
    accent: "#cf584b",
    canvas: portraitCanvas,
    category: "image",
    composition: "fashion-archive-stack",
    en: "Fashion Archive",
    id: "onepix.1080x1920.image-fashion-vintage",
    image: "fashion-textile-detail-4x5.webp",
    summary: "时装材质档案 / A tactile archive stack for fashion and material stories.",
    traits: ["fashion", "archive", "layered-textile"],
    variant: "fashion-archive",
    zh: "时装档案",
  }),
  define({
    accent: "#00a078",
    canvas: portraitCanvas,
    category: "image",
    compatibilityParameters: authorBrandParameters,
    composition: "full-bleed-bottom-caption",
    en: "Full-Bleed Notes",
    id: "onepix.1080x1920.image-full",
    image: "daylight-portrait-4x5.webp",
    summary: "满幅人物注脚 / A full-height image with a compact bottom caption band.",
    traits: ["full-bleed", "portrait", "bottom-caption"],
    variant: "full-bleed-caption",
    zh: "满幅注脚",
  }),
  define({
    accent: "#22a27d",
    canvas: portraitCanvas,
    category: "image",
    compatibilityParameters: signatureParameter,
    composition: "wellness-horizon-window",
    en: "Coastal Calm",
    id: "onepix.1080x1920.image-healing",
    image: "coastal-wellness-16x9.webp",
    summary: "海岸疗愈窗口 / An airy wellness layout built around a distant horizon.",
    traits: ["wellness", "horizon", "calm"],
    variant: "wellness-light",
    zh: "海岸疗愈",
  }),
  define({
    accent: "#ef6953",
    canvas: portraitCanvas,
    category: "image",
    compatibilityParameters: signatureParameter,
    composition: "health-column-index",
    en: "Everyday Wellness",
    id: "onepix.1080x1920.image-health-preservation",
    image: "healthy-food-preparation-4x5.webp",
    summary: "日常养护专栏 / A practical food-and-health column with a strong index.",
    traits: ["health", "food", "indexed-column"],
    variant: "health-column",
    zh: "日常养护",
  }),
  define({
    accent: "#f1705d",
    canvas: portraitCanvas,
    category: "image",
    composition: "dark-insight-cutout",
    en: "Life Insight",
    id: "onepix.1080x1920.image-life-insights",
    image: "contemporary-chinese-city-detail-4x5.webp",
    summary: "深色生活洞察 / A high-contrast cutout for concise urban observations.",
    traits: ["high-contrast", "urban", "cutout"],
    variant: "insight-dark",
    zh: "生活洞察",
  }),
  define({
    accent: "#139978",
    canvas: portraitCanvas,
    category: "image",
    compatibilityParameters: authorParameter,
    composition: "light-insight-cascade",
    en: "Light Insight",
    id: "onepix.1080x1920.image-life-insights-light",
    image: "botanical-close-up-4x5.webp",
    summary: "明亮生活洞察 / A cascading light layout for reflective everyday notes.",
    traits: ["light", "reflection", "cascade"],
    variant: "insight-light",
    zh: "明亮洞察",
  }),
  define({
    accent: "#df6255",
    canvas: portraitCanvas,
    category: "image",
    compatibilityParameters: authorParameter,
    composition: "long-read-editorial-spine",
    en: "Long Read",
    id: "onepix.1080x1920.image-long-text",
    image: "quiet-home-reading-4x5.webp",
    summary: "长文编辑脊线 / A text-forward reading layout with an anchored visual spine.",
    traits: ["long-form", "reading", "editorial-spine"],
    variant: "long-read",
    zh: "长文阅读",
  }),
  define({
    accent: "#00a383",
    canvas: portraitCanvas,
    category: "image",
    compatibilityParameters: Object.freeze({
      ...authorBrandParameters,
      accent_color: stringParameter("#00a383"),
      title_font_size: numberParameter(72),
    }),
    composition: "modern-modular-grid",
    en: "Modern Grid",
    id: "onepix.1080x1920.image-modern",
    image: "modern-technology-workspace-16x9.webp",
    summary: "现代模块网格 / A precise modular system for contemporary technology stories.",
    traits: ["technology", "modular", "grid"],
    variant: "modern-grid",
    zh: "现代网格",
  }),
  define({
    accent: "#ff4f78",
    canvas: portraitCanvas,
    category: "image",
    compatibilityParameters: authorBrandParameters,
    composition: "neon-type-block",
    en: "Neon Poster",
    id: "onepix.1080x1920.image-neon",
    image: "contemporary-chinese-city-detail-4x5.webp",
    summary: "明亮霓虹海报 / A vivid poster block balanced by clean neutral space.",
    traits: ["poster", "high-chroma", "type-block"],
    variant: "neon-poster",
    zh: "霓虹海报",
  }),
  define({
    accent: "#0e9a7b",
    canvas: portraitCanvas,
    category: "image",
    composition: "psychology-object-map",
    en: "Psychology Card",
    id: "onepix.1080x1920.image-psychology-card",
    image: "psychology-desk-objects-16x9.webp",
    summary: "心理物件图谱 / A calm object map for reflective psychology themes.",
    traits: ["psychology", "still-life", "object-map"],
    variant: "psychology-card",
    zh: "心理卡片",
  }),
  define({
    accent: "#8057c8",
    canvas: portraitCanvas,
    category: "image",
    compatibilityParameters: authorBrandParameters,
    composition: "violet-diagonal-accent",
    en: "Violet Accent",
    id: "onepix.1080x1920.image-purple",
    image: "fashion-textile-detail-4x5.webp",
    summary: "紫调对角强调 / A restrained violet diagonal paired with tactile neutral fabric.",
    traits: ["violet", "diagonal", "fashion"],
    variant: "violet-accent",
    zh: "紫调强调",
  }),
  define({
    accent: "#ee644f",
    canvas: portraitCanvas,
    category: "image",
    compatibilityParameters: authorBrandParameters,
    composition: "satire-caption-rail",
    en: "Satirical Panel",
    id: "onepix.1080x1920.image-satirical-cartoon",
    image: "hand-drawn-social-satire-16x9.webp",
    summary: "讽刺画面注栏 / An illustrated social panel with a firm caption rail.",
    traits: ["satire", "illustration", "caption-rail"],
    variant: "satirical-panel",
    zh: "讽刺画面",
  }),
  define({
    accent: "#f06a59",
    canvas: portraitCanvas,
    category: "image",
    compatibilityParameters: authorBrandParameters,
    composition: "black-type-island",
    en: "Black Type",
    id: "onepix.1080x1920.image-simple-black",
    image: "monochrome-line-art-16x9.webp",
    summary: "黑白字场孤岛 / A black typographic island around a spare line drawing.",
    traits: ["monochrome", "type-led", "island"],
    variant: "black-type",
    zh: "黑白字场",
  }),
  define({
    accent: "#159978",
    canvas: portraitCanvas,
    category: "image",
    compatibilityParameters: authorBrandParameters,
    composition: "line-drawing-open-grid",
    en: "Line Narrative",
    id: "onepix.1080x1920.image-simple-line-drawing",
    image: "monochrome-line-art-16x9.webp",
    summary: "单线开放叙事 / An open grid that gives line illustration room to breathe.",
    traits: ["line-art", "open-grid", "narrative"],
    variant: "line-drawing",
    zh: "单线叙事",
  }),
  define({
    accent: "#ea6755",
    canvas: portraitCanvas,
    category: "static",
    compatibilityParameters: Object.freeze({
      ...authorBrandParameters,
      background: stringParameter("local-editorial-image"),
    }),
    composition: "static-quote-centerline",
    en: "Static Quote",
    id: "onepix.1080x1920.static-default",
    image: "botanical-close-up-4x5.webp",
    summary: "静态引语中线 / A quiet centered quote over a local botanical source.",
    traits: ["static", "quote", "centerline"],
    variant: "static-quote",
    zh: "静态引语",
  }),
  define({
    accent: "#0c9879",
    canvas: portraitCanvas,
    category: "static",
    compatibilityParameters: excerptParameters,
    composition: "static-excerpt-bracket",
    en: "Static Excerpt",
    id: "onepix.1080x1920.static-excerpt",
    image: "psychology-desk-objects-16x9.webp",
    summary: "静态摘录括线 / A bracketed excerpt composition for still frames.",
    traits: ["static", "excerpt", "bracket"],
    variant: "static-excerpt",
    zh: "静态摘录",
  }),
  define({
    accent: "#ef6754",
    canvas: portraitCanvas,
    category: "video",
    compatibilityParameters: authorBrandParameters,
    composition: "video-caption-safe-zone",
    en: "Video Caption",
    id: "onepix.1080x1920.video-default",
    image: "cinema-still-composition-16x9.webp",
    summary: "视频字幕安全区 / A cinematic frame with a disciplined caption-safe zone.",
    traits: ["video", "cinematic", "caption-safe"],
    variant: "video-caption",
    zh: "视频字幕",
  }),
  define({
    accent: "#13a07c",
    canvas: portraitCanvas,
    category: "video",
    compatibilityParameters: signatureParameter,
    composition: "video-wellness-horizon",
    en: "Wellness Video",
    id: "onepix.1080x1920.video-healing",
    image: "coastal-wellness-16x9.webp",
    summary: "舒缓影像地平线 / A light video composition organized by a calm horizon.",
    traits: ["video", "wellness", "horizon"],
    variant: "video-wellness",
    zh: "舒缓影像",
  }),
  define({
    accent: "#e96355",
    canvas: landscapeCanvas,
    category: "image",
    compatibilityParameters: authorParameter,
    composition: "landscape-book-spread",
    en: "Landscape Book",
    id: "onepix.1920x1080.image-book",
    image: "quiet-home-reading-4x5.webp",
    summary: "横版书页展开 / A wide book-spread rhythm for reading and annotation.",
    traits: ["landscape", "reading", "book-spread"],
    variant: "landscape-book",
    zh: "横版书页",
  }),
  define({
    accent: "#f07858",
    canvas: landscapeCanvas,
    category: "image",
    compatibilityParameters: authorBrandParameters,
    composition: "film-still-letterbox",
    en: "Film Still",
    id: "onepix.1920x1080.image-film",
    image: "cinema-still-composition-16x9.webp",
    summary: "电影一刻宽幕 / A cinematic wide frame with measured letterbox notes.",
    traits: ["landscape", "cinematic", "letterbox"],
    variant: "film-still",
    zh: "电影一刻",
  }),
  define({
    accent: "#00a17b",
    canvas: landscapeCanvas,
    category: "image",
    compatibilityParameters: authorBrandParameters,
    composition: "landscape-full-side-note",
    en: "Landscape Full",
    id: "onepix.1920x1080.image-full",
    image: "contemporary-chinese-city-detail-4x5.webp",
    summary: "横版满幅侧注 / A full landscape image balanced by a narrow side note.",
    traits: ["landscape", "full-bleed", "side-note"],
    variant: "landscape-full",
    zh: "横版满幅",
  }),
  define({
    accent: "#eb6959",
    canvas: landscapeCanvas,
    category: "image",
    composition: "ultrawide-minimal-axis",
    en: "Ultrawide Minimal",
    id: "onepix.1920x1080.image-ultrawide-minimal",
    image: "botanical-close-up-4x5.webp",
    summary: "超宽极简轴线 / A sparse ultrawide axis with deliberate botanical detail.",
    traits: ["landscape", "minimal", "horizontal-axis"],
    variant: "ultrawide-minimal",
    zh: "超宽极简",
  }),
  define({
    accent: "#0aa181",
    canvas: landscapeCanvas,
    category: "image",
    composition: "wide-tech-console",
    en: "Wide Technology",
    id: "onepix.1920x1080.image-wide-darktech",
    image: "modern-technology-workspace-16x9.webp",
    summary: "技术横屏控制台 / A bright technical console with structured dark accents.",
    traits: ["landscape", "technology", "console-grid"],
    variant: "wide-technology",
    zh: "技术横屏",
  }),
]);
