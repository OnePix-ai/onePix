import {defaultStyleLayout,defaultStyleBrand,styleAssetBodySchema,type StyleAssetBodyV2} from "@onepix/domain";
/** Three named layout studies. They make no claim about model-generated art or cinematic quality. */
export function curatedStyleExamples(){
 const definitions=[
  {id:"onepix.000.full-bleed",name:"推荐 · 全幅字幕",summary:"全幅画面、深色文字底板与橙色强调线；适合字幕叙事。",colors:{surface:"#101A27",ink:"#FFFFFF",muted:"#D5DEE9",accent:"#FF8B45"},media:{x:0,y:0,width:1,height:1},title:{x:0.06,y:0.11,width:0.7,height:0.26},caption:{x:0.06,y:0.7,width:0.88,height:0.22},radius:0,titleSize:48,weight:800},
  {id:"onepix.000.stacked",name:"推荐 · 上下图文",summary:"上图下文、暖纸色底与细边框；适合图文讲解。",colors:{surface:"#FAF2E4",ink:"#261D14",muted:"#675A45",accent:"#D74F23"},media:{x:0.06,y:0.04,width:0.88,height:0.42},title:{x:0.06,y:0.5,width:0.88,height:0.14},caption:{x:0.06,y:0.66,width:0.88,height:0.26},radius:18,titleSize:44,weight:700},
  {id:"onepix.000.split",name:"推荐 · 左右分栏",summary:"左侧画面、右侧文字与青绿品牌色；适合资料与观点。",colors:{surface:"#0C3534",ink:"#F3FFFD",muted:"#C2E2DC",accent:"#2FE6C7"},media:{x:0.03,y:0.04,width:0.46,height:0.92},title:{x:0.54,y:0.1,width:0.4,height:0.24},caption:{x:0.54,y:0.4,width:0.4,height:0.52},radius:8,titleSize:44,weight:750},
 ] as const;
 return definitions.map(value=>{
  const layout=styleAssetBodySchema.parse({schema_version:2,style_type:"layout",description:value.summary,spec:{...defaultStyleLayout,mode:"fixed",composition:{density:"balanced",text_align:"left"},media:{fit:"cover",position:"center",corner_radius_px:value.radius},typography:{...defaultStyleLayout.typography,title_size_px:value.titleSize,body_size_px:22,title_weight:value.weight,title_line_height:1.1,body_line_height:1.4},caption:{...defaultStyleLayout.caption,safe_area:{top:0.02,right:0.02,bottom:0.02,left:0.02},max_lines:8,text_color:"muted",background:"surface"},layout_recipes:[{id:"onepix.authored-layout-v1",description:value.summary,regions:{media:value.media,title:value.title,caption:value.caption},layers:["media","title","caption"]}],decorations:[{id:"accent-line",kind:"line",region:{x:value.title.x,y:Math.max(0.02,value.title.y-0.025),width:0.2,height:0.005},color:"accent",opacity:1,border_color:"accent",border_width_px:0,corner_radius_px:0,placement:"above-media"}],logo:{region:{x:0.84,y:0.025,width:0.1,height:0.06},fit:"contain",opacity:1,corner_radius_px:4}}});
  const brand=styleAssetBodySchema.parse({schema_version:2,style_type:"brand",description:"与排版配套的颜色和字体；原始媒体保留本色。",spec:{...defaultStyleBrand,colors:value.colors}});
  if(layout.style_type!=="layout"||brand.style_type!=="brand")throw Error("Invalid curated layout example");
  return {...value,layout:layout as Extract<StyleAssetBodyV2,{style_type:"layout"}>,brand:brand as Extract<StyleAssetBodyV2,{style_type:"brand"}>};
 });
}

/** Reusable request intents; no generated specimen or perceptual quality claim is bundled. */
export function curatedGenerationStyles(){
 const policy={importance:"preferred",mechanisms:["prompt-guidance"]};
 const art=[
  {id:"photographic",name:"摄影指导",medium:"photographic",texture:"natural surfaces and restrained detail",lighting:"soft motivated daylight",details:"Realistic photography; preserve specified people, wardrobe and scene."},
  {id:"watercolor",name:"水彩指导",medium:"watercolor",texture:"visible paper grain and translucent washes",lighting:"gentle diffused light",details:"Hand-painted watercolor; preserve specified people, wardrobe and scene."},
  {id:"line-art",name:"线稿指导",medium:"ink",texture:"clean ink contours on plain paper",lighting:"minimal tonal shading",details:"Line drawing with sparse hatching; preserve specified people, wardrobe and scene."},
 ].map(value=>({id:`onepix.art.${value.id}`,name:value.name,body:styleAssetBodySchema.parse({schema_version:2,style_type:"art",description:"通过实际生成提示词表达；视觉效果尚未评估。",spec:{schema_version:1,medium:value.medium,palette:"",texture:value.texture,lighting:value.lighting,details:value.details,reference_images:[],native_preset:null,policy}})}));
 const camera=[{id:"still",name:"静止镜头指导",motion:"still",strength:0},{id:"gentle",name:"克制推进指导",motion:"push-in",strength:0.2},{id:"push",name:"明显推进指导",motion:"push-in",strength:0.8}].map(value=>({id:`onepix.camera.${value.id}`,name:value.name,body:styleAssetBodySchema.parse({schema_version:2,style_type:"camera",description:"图片采用本地平移缩放，视频采用文字指导；不保证模型实现真实摄影机运动。",spec:{schema_version:1,framing:"unspecified",angle:"unspecified",focal_intent:"",motion:value.motion,strength:value.strength,pacing:"unspecified",transition:"unspecified",applies_to:["image","video"],policy:{...policy,mechanisms:["prompt-guidance","local-motion"]}}})}));
 return [...art,...camera];
}
