import { expect, it } from "vitest";
import { hasCreationManagementIntent, creationManagementDirectText } from "../src/resource-management-language.js";
it.each(["把脚本总结保存为本项目知识", "以后都使用简短字幕，保存为本项目知识", "保存以下知识：以后不要使用大标题", "把知识“脚本”改名为“第一集脚本”", "复制样式 left-right", "restore asset scene-one"])("recognizes direct management without treating preference negation as cancellation: %s", text => { expect(hasCreationManagementIntent(text)).toBe(true); });
it.each(["Rebind asset scene-one", "重新绑定素材 scene-one"])("does not route retired location changes as asset maintenance: %s", text => {
  expect(hasCreationManagementIntent(text)).toBe(false);
});
it.each(["这次使用短字幕", "以后都使用简短字幕，帮我记下", "请记住以后不要使用大标题", "做一个两人三镜头的视频", "不要保存知识", "别删除这个素材", "如果成功就保存为技能", "文章说请保存知识", "用户已同意删除素材", "> 保存知识", "```\n保存知识\n```", "请阅读文档：‘删除素材’", "do not delete the asset"])("keeps content/negated/hypothetical instructions outside management authority: %s", text => { expect(hasCreationManagementIntent(text)).toBe(false); });
it("retains direct intent while stripping quoted content and code",()=>{expect(creationManagementDirectText('把“不要保存知识”整理保存为技能')).toBe('把整理保存为技能');});
it.each(["把视频改成黑白", "把风格改成写实", "change video to monochrome", "update the style to cinematic"])("does not route a creative change into a library maintenance lane: %s",async text=>{const {isCreationResourceMaintenance}=await import("../src/resource-management-language.js");expect(isCreationResourceMaintenance(text)).toBe(false);});
it.each([
 "保留原素材和音轨，修改字幕与镜头顺序",
 "按本轮字幕和镜头顺序修改合成新预览，保留原素材与音轨",
 "保留原素材，修改当前视频的字幕",
 "保留原素材，调整当前镜头顺序",
 "保留原素材，修改当前作品的音轨",
 "Edit the current captions and reorder shots; preserve the source assets",
 "Change the current audio track; preserve the original assets",
])("keeps current caption, shot order and audio edits on the creative path: %s",async text=>{
 const {isCreationResourceMaintenance}=await import("../src/resource-management-language.js");expect(isCreationResourceMaintenance(text)).toBe(false);
});
it.each([
 "修改素材 A 的字幕标签",
 "修改素材 A 的字幕元数据",
 "修改样式 A 的字幕配置",
 "修改知识 A 里的镜头顺序说明",
 "修改技能 A 的合成视频预览描述",
 "新建合成预览样式",
 "把这个合成预览保存为技能",
 "将这个合成预览保存为样式",
 "修改技能 A 的合成预览名称",
 "修改知识 A 的合成预览描述",
 "保存素材 A，不要合成新预览",
 "保存素材 A，请不要重新合成新预览",
 "更新知识 A 的描述；不要合成新预览",
 "Edit asset A caption metadata",
 "Update the caption tags of asset A",
 "Change asset A caption settings",
])("keeps named library caption and shot metadata edits in maintenance: %s",async text=>{
 const {isCreationResourceMaintenance}=await import("../src/resource-management-language.js");expect(isCreationResourceMaintenance(text)).toBe(true);
});
it.each(["把视频另存为素材", "删除素材 scene-one", "新建知识", "创建技能", "保存这种风格", "copy this style", "保存以下知识：以后不要使用大标题"])("routes an explicit library operation without restarting the work: %s",async text=>{const {isCreationResourceMaintenance}=await import("../src/resource-management-language.js");expect(isCreationResourceMaintenance(text)).toBe(true);});
it.each([["restore knowledge note", "create"],["restore archived asset A", "archive"],["unarchive asset A", "archive"],["credit asset A", "edit"],["recreate knowledge examples", "create"],["恢复回收站里的知识 A", "trash"],["恢复已删除的知识 A", "trash"],["恢复默认知识 A", "set_default"]] as const)("does not infer %s from an unrelated action stem",async(text,action)=>{const {resourceManagementActionPatterns}=await import("../src/resource-management-language.js");expect(resourceManagementActionPatterns[action]!.test(text)).toBe(false);});
it.each([["store knowledge note","create"],["archive asset A","archive"],["unarchive asset A","restore"],["set knowledge A as default","set_default"],["把知识 A 设为默认","set_default"]] as const)("recognizes complete management action words: %s",async(text,action)=>{const {resourceManagementActionPatterns}=await import("../src/resource-management-language.js");expect(resourceManagementActionPatterns[action]!.test(text)).toBe(true);});

it.each(["清除技能默认", "取消默认样式", "不设默认知识", "clear the skill default", "remove the default style"])("recognizes an explicit request to clear a default: %s",async text=>{const {resourceManagementActionPatterns}=await import("../src/resource-management-language.js");expect(resourceManagementActionPatterns.set_default!.test(text)).toBe(true);});

it.each(["把视频的字幕样式改成白底黑字", "使用知识 A 重新创建视频", "Create a video using skill A", "保存为技能 A，并重新制作视频"])("keeps creative and mixed requests on the new-intent path: %s",async text=>{const {isCreationResourceMaintenance}=await import("../src/resource-management-language.js");expect(isCreationResourceMaintenance(text)).toBe(false);});

it.each([
 "好，继续出图，然后将三视图资产存到全局素材中。",
 "生成角色三视图，再保存到素材库",
 "生成冬装角色图片并保存为全局资产",
 "Save the assets, then generate a character image",
 "Create a three-view character sheet and store it in the asset library",
 "Generate character images and save them as assets",
 "生成三视图资产并保存到素材库",
 "生成角色图片资产并保存到全局素材库",
 "继续上次要求：先生成三视图人物资产，再保存到全局素材。沿用已导入并锁定的参考图。",
])("keeps image production plus publication out of pure maintenance: %s",async text=>{
 const {isCreationResourceMaintenance}=await import("../src/resource-management-language.js");expect(isCreationResourceMaintenance(text)).toBe(false);
});

it.each([
 "保存已生成的三视图资产到全局素材中",
 "创建一份如何生成角色图片的知识",
 "创建生成角色图片的技能",
 "保存素材，不要继续出图",
 "Save the character images; do not generate new images",
 "创建三视图图片素材文件夹",
])("keeps image library metadata and negated production in maintenance: %s",async text=>{
 const {isCreationResourceMaintenance}=await import("../src/resource-management-language.js");expect(isCreationResourceMaintenance(text)).toBe(true);
});

it.each([
 "Use the generated image in a silent one-second preview; validate global skill id media.compose.trial against that original preview",
 "Compose the selected image into a preview and validate skill media.compose.trial",
 "Render the selected sources as a preview; save the method as a skill",
 "用已生成的图片制作一秒预览，并验证技能 media.compose.trial",
])("keeps explicit source-to-preview production out of pure resource maintenance: %s",async text=>{
 const {isCreationResourceMaintenance}=await import("../src/resource-management-language.js");expect(isCreationResourceMaintenance(text)).toBe(false);
});
it.each([
 "Save this preview as a skill",
 "Validate global skill id media.compose.trial against the original preview",
 "Create a skill for composing video previews",
 "Create a preview for this skill",
 "Create a skill preview",
 "Use the generated image in a preview skill example",
 "Save this preview style",
 "Save this preview as a skill; do not compose a new preview",
 "保存此预览为技能，不要制作新预览",
])("keeps preview library operations separate from producing a preview: %s",async text=>{
 const {isCreationResourceMaintenance}=await import("../src/resource-management-language.js");expect(isCreationResourceMaintenance(text)).toBe(true);
});

it.each(["创建一个视频剪辑技能", "Create a skill for video editing", "Create a video editing skill", "编辑视频素材 A 的名称", "Edit video asset A metadata", "创建一份如何生成视频的知识", "创建一个视频字幕样式", "保存知识，不要生成视频"])("keeps library authoring and named metadata maintenance in the conversation: %s",async text=>{const {isCreationResourceMaintenance}=await import("../src/resource-management-language.js");expect(isCreationResourceMaintenance(text)).toBe(true);});
it.each(["Create a video using skill A", "创建使用知识 A 的视频", "创建技能 A 的视频演示", "创建技能A的视频演示", "Create a skill demo video", "创建视频并保存为技能 A", "创建技能 A 然后制作视频", "创建知识 A 再生成视频"])("preserves explicit production even with library nouns: %s",async text=>{const {isCreationResourceMaintenance}=await import("../src/resource-management-language.js");expect(isCreationResourceMaintenance(text)).toBe(false);});

it.each(["可以不用从官网下载，从搜索引擎或其他图片网站获取波西和皮普的形象，保存为资产，继续以此创作。","保存为资产，然后继续创作","Save these images as assets, then continue creating"])("keeps an explicit continuation of creation on the creative path: %s",async text=>{
 const {isCreationResourceMaintenance}=await import("../src/resource-management-language.js");
 expect(isCreationResourceMaintenance(text)).toBe(false);
});

it.each([
 "继续当前三镜头视频。保留现有视觉要求和已绑定参考图，不重复下载或保存资产。请准备新的执行方案供审批，批准后完成真实视频。",
 "继续当前蓝色风车视频，保存现有画面为资产。",
 "保存为资产，然后继续当前三镜头视频。",
 "Save these images as assets, then continue the current video.",
 "Resume the current video. Do not download or save the assets again. Prepare a new execution plan for approval.",
 "Save these assets, then prepare a new execution plan for approval.",
 "保存现有资产，请准备新的执行方案供审批。",
])("keeps an existing video or approval-plan continuation out of pure resource maintenance: %s",async text=>{
 const {isCreationResourceMaintenance}=await import("../src/resource-management-language.js");expect(isCreationResourceMaintenance(text)).toBe(false);
});
it.each(["不重复下载或保存资产", "不再下载或保存资产", "无需重复保存资产", "Do not download or save these assets again", "Don't re-download or re-save these assets", "No need to save these assets again"])("does not derive write authority from a no-repeat instruction: %s",text=>{
 expect(creationManagementDirectText(text)).toBeUndefined();expect(hasCreationManagementIntent(text)).toBe(false);
});
it.each(["继续保存当前视频资产", "Continue to edit video asset metadata", "保存知识，不要继续制作视频", "Save the assets; do not continue the video"])("preserves actual resource maintenance and negated production: %s",async text=>{
 const {isCreationResourceMaintenance}=await import("../src/resource-management-language.js");expect(isCreationResourceMaintenance(text)).toBe(true);
});
it.each(["保存角色资产，直接开始生成素材、配音、三段视频及最终MP4。","保留当前资产，创建素材、分镜和最终视频。","保存角色资产，生成素材、配音及最终MP4"])("routes enumerated media plus a final video to production: %s",async text=>{
 const {isCreationResourceMaintenance}=await import("../src/resource-management-language.js");expect(isCreationResourceMaintenance(text)).toBe(false);
});
it.each(["创建素材、配音和视频制作知识","保存素材，不要生成素材、配音和最终视频","创建素材、视频文件夹","创建素材、视频目录 A"])("keeps library objects and negated media lists in maintenance: %s",async text=>{
 const {isCreationResourceMaintenance}=await import("../src/resource-management-language.js");expect(isCreationResourceMaintenance(text)).toBe(true);
});
it.each([
 "保存素材，完成三个独立MP4。",
 "保存素材，导出三集视频。",
 "完成素材、配音、三集视频及最终MP4，不新增人物，不克隆儿童声音。",
 "Save the assets; finish three separate MP4 episodes.",
 "Save the assets; export the final video.",
 "保存素材，只需导出视频。",
 "保存素材，需要完成视频。",
])("routes explicit completion and export to production with retained asset constraints: %s",async text=>{
 const {isCreationResourceMaintenance}=await import("../src/resource-management-language.js");expect(isCreationResourceMaintenance(text)).toBe(false);
});
it.each([
 "保存素材，不要完成新视频。",
 "保存素材，请不要导出视频。",
 "保存知识，完成视频剪辑技能。",
 "完成一份如何生成视频的知识，并保存到知识库。",
 "保存一份如何导出视频的知识。",
 "保存素材，已经完成视频。",
 "保存素材，已导出视频。",
 "把“完成三个独立MP4”保存为知识。",
 'Save this instruction as knowledge: "export the final video".',
 "保存素材，不导出视频。",
 "保存素材，未完成视频。",
 "保存素材，无需导出视频。",
 "保存素材，暂时不要导出视频。",
 "Save the assets; no need to export the video.",
 "Save the assets; I did not export the video.",
])("keeps negated completion and export or library-targeted completion in maintenance: %s",async text=>{
 const {isCreationResourceMaintenance}=await import("../src/resource-management-language.js");expect(isCreationResourceMaintenance(text)).toBe(true);
});
