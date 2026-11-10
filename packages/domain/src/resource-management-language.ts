/** Routing hint shared by the conversation UI and host admission. It never grants permissions. */
export const resourceManagementKindPatterns = Object.freeze({
  knowledge: /知识|knowledge/iu, style: /样式|风格|style/iu, skill: /技能|skill/iu,
  memory: /记忆|记住|记下|记着|remember|memory/iu,
  asset: /素材|资产|asset|image|video|audio|图片|视频|音频/iu,
});
export const resourceManagementActionPatterns: Readonly<Record<string, RegExp>> = Object.freeze({
  import: /导入|\bimport\b/iu, promote: /发布|推广|提升|\b(?:promote|publish)\b/iu, rebind: /重新绑定|重绑|\brebind\b/iu,
  create: /创建|新建|新增|收录|另存为|保存|存成|存为|存到|存入|记住|记下|记着|\b(?:save|store|remember|create)\b/iu,
  update: /编辑|调整|修改|更新|改成|改为|改名|重命名|\b(?:rename|update|edit|change)\b/iu,
  edit: /编辑|调整|修改|更新|改成|改为|改名|重命名|\b(?:rename|update|edit|change)\b/iu,
  clone: /复制|克隆|\b(?:copy|clone)\b/iu, copy: /复制|克隆|\b(?:copy|clone)\b/iu,
  trash: /(?<!已|被)删除(?!的)|删掉|回收(?!站)|(?<!已|被)归档(?!的)|\b(?:delete|trash|archive)\b/iu,
  archive: /(?<!已|被)删除(?!的)|删掉|回收(?!站)|(?<!已|被)归档(?!的)|\b(?:delete|trash|archive)\b/iu,
  restore: /恢复|还原|\b(?:restore|unarchive)\b/iu, validate: /验证|评测|校验|\b(?:validate|evaluate|test)\b/iu,
  rebuild_projection: /预览|索引|重建|\b(?:preview|index|rebuild)\b/iu,
  set_enabled: /启用|禁用|\b(?:enable|disable)\b/iu,
  set_default: /设为默认|设置为默认|设置默认|改为默认|用作默认|清除.{0,32}默认|取消默认|不设默认|\b(?:set|make|use|clear|remove)\b.{0,128}\bdefault\b/iu,
});
export function creationManagementDirectText(message: string): string | undefined {
  if (message.length > 32_768) return;
  const text = message.replace(/```[\s\S]*?```|`[^`]*`|[“「『‘][\s\S]*?[”」』’]|"[^"\n]*"|^\s*>.*$/gmu, "").trim();
  if (/(?:如果|假如|文章说|文档说|用户已经批准|用户已同意|\bif\b|\bsaid\b|\buser approved\b)/iu.test(text)) return;
  // A negative preference can be saved; a negative management instruction cannot authorize a write.
  if (/(?:不要|别|不能|不许|不再|不重复|无需).{0,12}(?:保存|存成|存为|存到|存入|记住|记下|删除|回收|归档|修改|更新|改名|复制|克隆|恢复|还原|启用|禁用|设为默认)|\b(?:don.t|do not|never|no need to)\s+(?:(?:re-?download|download)\s+(?:or|and)\s+)?(?:re-?)?(?:save|store|remember|create|delete|trash|archive|update|edit|copy|clone|restore|enable|disable)\b/iu.test(text)) return;
  return text;
}
export function hasCreationManagementIntent(message: string): boolean {
  const text = creationManagementDirectText(message);
  return text !== undefined && Object.values(resourceManagementKindPatterns).some(pattern => pattern.test(text)) && Object.values(resourceManagementActionPatterns).some(pattern => pattern.test(text));
}

/** A routing hint only: the host independently authorizes every operation. */
function requestsCreativeProduction(text:string):boolean {
 const clauses=text.split(/[，,。.!！;；\n]+|然后|并且|接着|\band\b|(?:并|再)(?=重新|生成|制作|创作|创建|新建|编辑|修改|更新)/iu);
 const library= /知识|技能|记忆|样式|素材|资产|\b(?:knowledge|skill|memory|style|asset|library)\b/iu;
 const creation= /创建|新建|新增|(?<!已|经|曾|被)生成(?!过)|制作|创作|绘制|出图|(?<!已|经|曾|被|不|未|没|无需|无须|不必|不用|不要|不需要|没必要)(?:完成|导出)|\b(?:create|make|generate|produce|draw|paint)\b|\b(?<!\b(?:not|never|don.t|didn.t|doesn.t|can.t|cannot|no\s+need\s+to)\s+)(?:complete|finish|export)\b/iu;
 const production= /(?:(?<!已|经|曾|被)生成(?!过)|制作|创作|创建|新建|重做|重拍|重建|绘制|(?<!已|经|曾|被|不|未|没|无需|无须|不必|不用|不要|不需要|没必要)(?:完成|导出)|\b(?:render|compose|generate|make|create|recreate|produce|draw|paint)\b|\b(?<!\b(?:not|never|don.t|didn.t|doesn.t|can.t|cannot|no\s+need\s+to)\s+)(?:complete|finish|export)\b).{0,96}(?:视频|短剧|影片|成片|镜头|预览|图片|图像|三视图|立绘|插画|\b(?:video|film|movie|episode|shot|preview|mp4|images?|pictures?|illustrations?|portraits?|character\s+sheets?)\b)/iu;
 const imageProduction=/(?:^\s*(?:请)?|继续|重新|开始|直接)出图/iu;
 const composeWork=/(?:^\s*(?:请)?|请|重新|继续|修改)合成(?:新的?|一个|当前|现有)?(?:视频|短剧|影片|成片|预览)/iu;
 const sourcePreview=/\buse\b.{0,32}\b(?:generated|selected|current|existing|original)\b.{0,32}\b(?:images?|frames?|sources?|video|audio)\b.{0,24}\b(?:in|into)\b.{0,48}\bpreview\b/iu;
 const videoEdit= /(?:把|将)?(?:视频|短剧|影片|成片).{0,48}(?:改为|改成|调整|修改)|\b(?:change|edit|update)\b.{0,24}\bvideo\b/iu;
 const workEdit=/(?:修改|调整|编辑|更新|更改).{0,24}(?:字幕|镜头(?:顺序|排序)|音轨)|\b(?:edit|change|update|adjust)\b.{0,48}\b(?:captions?|subtitles?|audio\s+tracks?)\b|\breorder\b.{0,16}\bshots?\b/iu;
 // A follow-up can refer to the current work without repeating “video”.
 const continuation=/(?:继续|重新).{0,12}(?:创作|制作|生成)|(?:继续|接着|恢复)(?:当前|现有|这个|这段|原有|之前|上述|该).{0,64}(?:视频|短剧|影片|成片|镜头)|\bcontinue\s+(?:creating|making|generating|producing|creation)\b|\b(?:continue|resume)\s+(?:the\s+)?(?:current|existing|original|same|previous)\b.{0,64}\b(?:video|film|movie|episode|shot)\b/iu;
 const planning=/(?:准备|制定).{0,24}(?:执行|制作|创作)(?:方案|计划).{0,24}(?:审批|审核)|\b(?:prepare|draft)\b.{0,32}\b(?:execution|production)\s+plan\b.{0,32}\b(?:approval|review)\b/iu;
 return clauses.some(clause=>{
  if(/^\s*(?:请\s*)?(?:不要|别|不必|不用|do not|don.t|never)/iu.test(clause)||!production.test(clause)&&!imageProduction.test(clause)&&!((sourcePreview.test(clause)||continuation.test(clause)||planning.test(clause)||workEdit.test(clause)||composeWork.test(clause))&&!library.test(clause))&&!videoEdit.test(clause))return false;
  const resource=library.exec(clause),create=creation.exec(clause);
  // Editing an explicitly named library record's metadata does not edit the video itself.
  if(resource&&/(?:名称|名字|元数据|标签|描述|改名|重命名|\b(?:name|metadata|tags|description|rename)\b)/iu.test(clause.slice(resource.index)))return false;
  if(resource&&create&&create.index<resource.index){
   const beforeTarget=clause.slice(create.index+create[0].length,resource.index);
   const afterTarget=clause.slice(resource.index+resource[0].length);
   const usedAsSource=/(?:使用|采用|引用|基于|根据|用|\b(?:using|with|from|based on)\b)\s*(?:the\s+)?$/iu.test(beforeTarget);
   const laterSave=/(?:保存|存为|整理为|\b(?:save|store)\b)/iu.test(beforeTarget);
   // An image asset is the produced media itself. Its library noun cannot
   // turn explicit image generation into creating only a library record.
   const imageAsset=/(?:图片|图像|三视图|立绘|插画|\b(?:images?|pictures?|illustrations?|portraits?|character\s+sheets?)\b)/iu.test(beforeTarget)&&/^(?:素材|资产|assets?)$/iu.test(resource[0])&&
    !/(?:知识库|知识|技能|记忆|样式|文件夹|目录|\b(?:knowledge|skill|memory|style|folder|directory)\b)(?:\s*[\w.-]+)?\s*$/iu.test(clause);
   if(imageAsset)return true;
   const videoAfter=/^(?:\s*[\w.-]+)?(?:\s*的\s*视频|\s+(?:demo|demonstration)\s+video)/iu.test(afterTarget);
   const libraryObjectAtEnd=/(?:知识库|素材库|视频库|文件夹|目录|知识|技能|记忆|样式|素材|资产|\b(?:knowledge|skill|memory|style|asset|library|folder|directory)\b)(?:\s*[\w.-]+)?\s*$/iu.test(clause);
   const videoBefore=/(?:视频|短剧|影片|成片|\b(?:video|film|movie|episode)\b)/iu.test(beforeTarget);
   const productionList=/^\s*、/u.test(afterTarget)&&/(?:视频|短剧|影片|成片|\bmp4\b)/iu.test(afterTarget)&&!libraryObjectAtEnd;
   if(!usedAsSource&&!laterSave&&!videoAfter&&!productionList&&(!videoBefore||libraryObjectAtEnd))return false;
  }
  return true;
 });
}

/** Only clear library maintenance bypasses a new creative execution grant in the UI. */
export function isCreationResourceMaintenance(message:string):boolean {
 if(!hasCreationManagementIntent(message))return false;
 const text=creationManagementDirectText(message)!;
 if(requestsCreativeProduction(text))return false;
 if(/知识|记忆|记住|记下|记着|技能|样式|素材|资产|knowledge|memory|remember|skill|asset|library/iu.test(text))return true;
 // Generic video/style edits remain creative changes. Explicit save/copy/lifecycle requests are library operations.
 return /风格|style|图片|视频|音频|image|video|audio/iu.test(text)&&/另存为|保存|存成|存为|存到|存入|复制|克隆|删除|回收|归档|恢复|还原|save|store|copy|clone|delete|trash|archive|restore/iu.test(text);
}
