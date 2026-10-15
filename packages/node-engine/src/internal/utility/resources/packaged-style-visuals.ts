// Semantic visual values transcribed from the authored template CSS.
// Local regions describe one scene; they do not prescribe shot order or motion.
export interface PackagedStyleVisual {
  readonly surface: string; readonly ink: string; readonly muted: string;
  readonly titleSize: number; readonly bodySize: number;
  readonly align: "left" | "center" | "right"; readonly radius: number;
  readonly media: readonly [number, number, number, number];
  readonly copy: readonly [number, number, number, number];
}

export const packagedStyleVisuals: Readonly<Record<string, PackagedStyleVisual>> = Object.freeze({
  "minimal-framed": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":58,"bodySize":22,"align":"left","radius":0,"media":[0.062962,0.062962,0.874074,0.874074],"copy":[0.135185,0.094444,0.477629,0.77037]},
  "asset-default": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":68,"bodySize":28,"align":"left","radius":0,"media":[0,0,1,0.957291],"copy":[0.133333,0.725,0.733333,0.204166]},
  "glass-editorial": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":72,"bodySize":28,"align":"left","radius":0,"media":[0,0.052083,1,0.901041],"copy":[0.131481,0.623958,0.737037,0.298958]},
  "book-notes": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":70,"bodySize":28,"align":"left","radius":0,"media":[0.103703,0.0625,0.896296,0.395833],"copy":[0.29074,0.496875,0.605555,0.451041]},
  "graphic-story": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":74,"bodySize":28,"align":"left","radius":0,"media":[0.064814,0.044791,0.87037,0.510416],"copy":[0.064814,0.586458,0.638888,0.367708]},
  "editorial-default": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":78,"bodySize":28,"align":"left","radius":0,"media":[0.081481,0,0.918518,0.5375],"copy":[0.081481,0.427083,0.768518,0.512499]},
  "gallery-elegant": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":66,"bodySize":28,"align":"left","radius":0,"media":[0.101851,0,0.398148,0.947916],"copy":[0.57037,0.1,0.346296,0.804166]},
  "excerpt-focus": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":76,"bodySize":28,"align":"left","radius":0,"media":[0.083333,0.044791,0.6,0.375],"copy":[0.244444,0.454166,0.672222,0.498958]},
  "fashion-archive": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":72,"bodySize":28,"align":"left","radius":0,"media":[0.07037,0,0.929629,0.713541],"copy":[0.07037,0.589583,0.788888,0.33125]},
  "full-bleed-caption": {"surface":"#17211F","ink":"#FFFFFF","muted":"#E6EBE8","titleSize":76,"bodySize":28,"align":"left","radius":0,"media":[0,0,1,1],"copy":[0.077777,0.6875,0.844444,0.265625]},
  "wellness-light": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":70,"bodySize":28,"align":"center","radius":8,"media":[0.088888,0.057291,0.822222,0.317708],"copy":[0.088888,0.411458,0.822222,0.539583]},
  "health-column": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":68,"bodySize":28,"align":"left","radius":0,"media":[0.085185,0,0.524074,1],"copy":[0.288888,0.08125,0.57037,0.7875]},
  "insight-dark": {"surface":"#17211F","ink":"#F4F6F3","muted":"#B9C3BF","titleSize":82,"bodySize":28,"align":"left","radius":0,"media":[0.083333,0.052083,0.833333,0.34375],"copy":[0.083333,0.43125,0.683333,0.51875]},
  "insight-light": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":72,"bodySize":28,"align":"left","radius":0,"media":[0.083333,0.057291,0.833333,0.432291],"copy":[0.083333,0.336458,0.601851,0.615625]},
  "long-read": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":64,"bodySize":30,"align":"left","radius":0,"media":[0.198148,0.048958,0.801851,0.270833],"copy":[0.131481,0.359375,0.79074,0.591666]},
  "modern-grid": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":70,"bodySize":28,"align":"left","radius":0,"media":[0.074074,0.046875,0.851851,0.395833],"copy":[0.074074,0.473958,0.8,0.479166]},
  "neon-poster": {"surface":"#10201C","ink":"#F9FAF8","muted":"#B7C7C2","titleSize":92,"bodySize":28,"align":"left","radius":0,"media":[0,0,1,0.953125],"copy":[0.116666,0.455208,0.766666,0.469791]},
  "psychology-card": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":66,"bodySize":28,"align":"left","radius":0,"media":[0.096296,0.058333,0.807407,0.3125],"copy":[0.175925,0.436458,0.648148,0.486458]},
  "violet-accent": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":74,"bodySize":28,"align":"left","radius":0,"media":[0.074074,0.05,0.851851,0.427083],"copy":[0.074074,0.510416,0.74074,0.442708]},
  "satirical-panel": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":70,"bodySize":28,"align":"left","radius":0,"media":[0.068518,0.04375,0.862962,0.40625],"copy":[0.344444,0.48125,0.587037,0.472916]},
  "black-type": {"surface":"#111615","ink":"#F7F8F5","muted":"#C5CCC8","titleSize":88,"bodySize":28,"align":"left","radius":0,"media":[0.079629,0.047916,0.84074,0.291666],"copy":[0.079629,0.373958,0.761111,0.578125]},
  "line-drawing": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":68,"bodySize":28,"align":"left","radius":0,"media":[0,0.052083,1,0.375],"copy":[0.087037,0.461458,0.611185,0.489583]},
  "static-quote": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":82,"bodySize":28,"align":"center","radius":0,"media":[0,0,1,1],"copy":[0.083333,0.052083,0.833333,0.895833]},
  "static-excerpt": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":76,"bodySize":28,"align":"left","radius":0,"media":[0.233333,0.046875,0.766666,0.302083],"copy":[0.125925,0.382291,0.798148,0.569791]},
  "video-caption": {"surface":"#17211F","ink":"#FFFFFF","muted":"#DFE6E3","titleSize":76,"bodySize":28,"align":"left","radius":0,"media":[0,0,1,0.953125],"copy":[0.12037,0.710416,0.759259,0.214583]},
  "video-wellness": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":72,"bodySize":28,"align":"left","radius":0,"media":[0,0.05,1,0.34375],"copy":[0.085185,0.429166,0.829629,0.521875]},
  "landscape-book": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":70,"bodySize":24,"align":"left","radius":0,"media":[0.05,0,0.395833,1],"copy":[0.491666,0.064814,0.458333,0.87037]},
  "film-still": {"surface":"#111716","ink":"#F8F9F7","muted":"#C9D1CE","titleSize":68,"bodySize":22,"align":"left","radius":0,"media":[0,0.075925,1,0.487037],"copy":[0.046875,0.601851,0.90625,0.331481]},
  "landscape-full": {"surface":"#18211E","ink":"#FFFFFF","muted":"#E3E8E5","titleSize":72,"bodySize":23,"align":"left","radius":0,"media":[0,0,1,1],"copy":[0.697916,0.129629,0.229166,0.74074]},
  "ultrawide-minimal": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":64,"bodySize":23,"align":"left","radius":0,"media":[0.416666,0,0.583333,1],"copy":[0.0625,0.075925,0.314583,0.848148]},
  "wide-technology": {"surface":"#F7F8F5","ink":"#17211F","muted":"#66706D","titleSize":66,"bodySize":23,"align":"left","radius":0,"media":[0,0,0.635416,1],"copy":[0.665625,0.122222,0.2625,0.755555]},
});
