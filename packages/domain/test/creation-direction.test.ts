import { expect, it } from "vitest";
import { currentTaskAgentCompositionSchema, creationDirection } from "../src/index.js";

it("persists delegation alongside the original permission and model choices",()=>{
  const c={schema_version:3,source_selections:{skills:[],knowledge:[]},permission_mode:"read-only",execution_selection:"agent"};
  expect(currentTaskAgentCompositionSchema.parse(c)).toEqual(c);
  expect(currentTaskAgentCompositionSchema.safeParse({...c,execution_selection:"anything"}).success).toBe(false);
});

it.each([
 ["帮我拍个短片", "agent"],
 ["帮忙想想怎么拍", "agent"],
 ["先出方案给我审，再制作","plan_review"],
 ["先给我看下方案", "plan_review"],
 ["先把方案发给我看看，确认后再拍","plan_review"],
 ["等我确认再执行","plan_review"],
 ["不要直接生成","plan_review"],
 ["不用给我确认，直接生成","direct"],
 ["不用先看方案，直接生成","direct"],
 ["不要联网，直接生成视频","direct"],
 ["不用给我出方案，直接生成","direct"],
 ["不要分阶段审阅，直接制作","direct"],
 ["I will review the exact plan before generation.","plan_review"],
 ["Do not render directly","plan_review"],
 ["分阶段审阅，但先别生成", "plan_review"],
 ["不要直接生成，先给我看下方案", "plan_review"],
 ["先给我审一遍", "plan_review"],
 ["我确认之前别直接生成", "plan_review"],
 ["先给我看看角色设计","interactive"],
 ["分阶段审阅，每一步都让我确认", "interactive"],
 ["按分镜直接生成", "direct"],
 ["不要出方案，直接出片", "direct"],
 ["Show me a plan first", "plan_review"],
 ["Review each stage", "interactive"],
 ["Generate directly", "direct"],
 ["Don't search online. Generate directly.", "direct"],
 ["字幕写上“禁止直接生成”，然后直接出片", "direct"],
 ["帮我给视频加一句字幕“直接生成”", "agent"],
])("respects explicit instructions in %s",(text,selection)=>{
  expect(creationDirection(text).selection).toBe(selection);
});

it.each([
  "禁止直接生成视频",
  "不允许直接生成视频",
  "不要给我直接生成视频",
  "不可以直接制作",
  "别急着直接出片",
  "不要直接帮我生成",
  "不准 直接生成",
  "禁止付费生成",
  "别跳过审核直接生成",
  "禁止直接生成，即使我曾说直接生成",
  "I do not want to generate directly",
  "Don't directly generate a video",
  "Do not skip the review",
  "You must not generate directly",
  "No paid generation",
  "I don’t want you to render directly",
])("requires approval even when a negated instruction contains a direct action in %s", text => {
  expect(creationDirection(text).selection).toBe("plan_review");
});

it.each([
  "不可以联网",
  "不用在线搜索",
  "禁止使用浏览器",
  "Do not use a browser",
  "I don't want you to browse the web",
])("withholds research when online access is explicitly denied in %s", text => {
  expect(creationDirection(text).offline).toBe(true);
});

it.each(["不要联网，先出方案","不允许联网搜索","别联网","不使用网络","禁止网络搜索","do not use the internet","don’t search online","不用搜索资料","仅使用本地资料","Do not browse the web","Use only existing assets","只用现有素材重新剪辑"])("removes web authority for %s",text=>{
  expect(creationDirection(text).offline).toBe(true);
});
it("limits local recomposition without excluding analysis of reference material",()=>{
  expect(creationDirection("只用现有素材重新剪辑")).toMatchObject({composeOnly:true,offline:true});
  expect(creationDirection("只用现有素材剪一个视频")).toMatchObject({composeOnly:true,offline:true});
  expect(creationDirection("只用现有素材分析角色")).toMatchObject({composeOnly:false,offline:true});
  expect(creationDirection("先搜索，再用我提供的角色图生成")).toMatchObject({composeOnly:false,offline:false});
});
