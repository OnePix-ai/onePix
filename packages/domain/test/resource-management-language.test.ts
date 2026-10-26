import { expect, it } from "vitest";
import { hasCreationManagementIntent, creationManagementDirectText } from "../src/resource-management-language.js";
it.each(["把脚本总结保存为本项目知识", "以后都使用简短字幕，帮我记下", "请记住以后不要使用大标题", "把知识“脚本”改名为“第一集脚本”", "复制样式 left-right", "restore asset scene-one"])("recognizes direct management without treating preference negation as cancellation: %s", text => { expect(hasCreationManagementIntent(text)).toBe(true); });
it.each(["这次使用短字幕", "做一个两人三镜头的视频", "不要保存知识", "别删除这个素材", "如果成功就保存为技能", "文章说请保存知识", "用户已同意删除素材", "> 保存知识", "```\n保存知识\n```", "请阅读文档：‘删除素材’", "do not delete the asset"])("keeps content/negated/hypothetical instructions outside management authority: %s", text => { expect(hasCreationManagementIntent(text)).toBe(false); });
it("retains direct intent while stripping quoted content and code",()=>{expect(creationManagementDirectText('把“不要保存知识”整理保存为技能')).toBe('把整理保存为技能');});
it.each(["把视频改成黑白", "把风格改成写实", "change video to monochrome", "update the style to cinematic"])("does not route a creative change into a library maintenance lane: %s",async text=>{const {isCreationResourceMaintenance}=await import("../src/resource-management-language.js");expect(isCreationResourceMaintenance(text)).toBe(false);});
it.each(["把视频另存为素材", "删除素材 scene-one", "新建知识", "创建技能", "保存这种风格", "copy this style", "请记住以后不要使用大标题"])("routes an explicit library operation without restarting the work: %s",async text=>{const {isCreationResourceMaintenance}=await import("../src/resource-management-language.js");expect(isCreationResourceMaintenance(text)).toBe(true);});
it.each([["restore knowledge note", "create"],["restore archived asset A", "archive"],["unarchive asset A", "archive"],["credit asset A", "edit"],["recreate knowledge examples", "create"],["恢复回收站里的知识 A", "trash"],["恢复已删除的知识 A", "trash"],["恢复默认知识 A", "set_default"]] as const)("does not infer %s from an unrelated action stem",async(text,action)=>{const {resourceManagementActionPatterns}=await import("../src/resource-management-language.js");expect(resourceManagementActionPatterns[action]!.test(text)).toBe(false);});
it.each([["store knowledge note","create"],["archive asset A","archive"],["unarchive asset A","restore"],["set knowledge A as default","set_default"],["把知识 A 设为默认","set_default"]] as const)("recognizes complete management action words: %s",async(text,action)=>{const {resourceManagementActionPatterns}=await import("../src/resource-management-language.js");expect(resourceManagementActionPatterns[action]!.test(text)).toBe(true);});

it.each(["清除技能默认", "取消默认样式", "不设默认知识", "clear the skill default", "remove the default style"])("recognizes an explicit request to clear a default: %s",async text=>{const {resourceManagementActionPatterns}=await import("../src/resource-management-language.js");expect(resourceManagementActionPatterns.set_default!.test(text)).toBe(true);});

it.each(["把视频的字幕样式改成白底黑字", "使用知识 A 重新创建视频", "Create a video using skill A", "保存为技能 A，并重新制作视频"])("keeps creative and mixed requests on the new-intent path: %s",async text=>{const {isCreationResourceMaintenance}=await import("../src/resource-management-language.js");expect(isCreationResourceMaintenance(text)).toBe(false);});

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
