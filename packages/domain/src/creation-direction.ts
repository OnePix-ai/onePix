import type { CreationAuthorizationV1 } from "./creation-policy.js";

type Selection = "agent" | CreationAuthorizationV1["execution_policy"]["mode"];

/**
 * Only pin explicit user instructions. Subject, duration, project size and the
 * need for research are decisions for the actual creation agent. Never inspect
 * attachments, tool results, the assistant's reply or quoted script dialogue.
 */
export function creationDirection(message: string) {
  const text = message.normalize("NFKC").toLowerCase()
    .replace(/“[^”]*”|「[^」]*」|"[^"]*"|`[^`]*`/gu, " ")
    .replace(/\s+/gu, " ");
  const existingOnly = /(?:只|仅)(?:能|允许|可)?(?:用|使用|利用|基于|采用|根据|参考|依靠|拿)(?:我(?:提供|上传)的?|已有的?|现有的?|本地的?|原有的?|原始的?|给定的?){1,2}(?:视频|片段|素材|资料|文件|镜头|原片)|\b(?:only (?:use )?|using only |use only )(?:the )?(?:existing|local|supplied|provided|attached) (?:assets|files|clips|footage|materials?)\b/u.test(text);
  const composeOnly = existingOnly && /剪辑|混剪|重剪|剪(?:成|出|一?[个段条版])|拼接|合成|\b(?:edit|re-?edit|splice|stitch|assemble)\b/u.test(text);
  // Scope the denial to the adjacent action. "不要联网，直接生成" still permits generation.
  const constraints = text
    .replace(/(?:不(?:要|用|得|许|准|必|允许|需要|可以|能|想)|严禁|禁止|别|无需|暂不|先不) ?/gu, "不要")
    .replace(/\b(?:don['’]t|do not|never|must not|should not|shouldn['’]t|cannot|can['’]t)(?: want (?:you )?to)? /gu, "do not ");
  const offline = existingOnly ||
    /(?:不要|不)(?:再|去|进行|使用)?(?:联网|上网|网搜|在线搜索|搜索|查网|浏览网页|浏览器|网络|网上查)|(?:全程|仅限)离线/u.test(constraints) ||
    /\b(?:offline|(?:no|without|do not) (?:using |use |go )?(?:the |a )?(?:brows(?:e|er|ing)|online|internet|network|web|search(?:ing)?))\b/u.test(constraints);
  // A negative or pending review instruction always wins over a request to run.
  const workflow = text.replace(/(?:不用|不必|无需|不要|别)(?:先|再)?(?:给我|让我)?(?:看(?:看)?方案|确认|分阶段审阅|分阶段确认|审核方案)/gu, " ");
  const hold = /不要(?:(?:给我|帮我|急着|直接|立即|马上|自动|开始|去|把它) ?){0,3}(?:生成|出片|制作|执行|开拍|合成|剪辑|导出|拍|付费|跳过(?:审核|确认|审批))/u.test(constraints) ||
    /\b(?:do not (?:directly |automatically )?(?:generate|render|execute|produce|skip (?:the )?review)|no paid generation)\b/u.test(constraints);
  const staged = /(?:分阶段|逐步|逐个阶段|一步一步|每(?:一)?步|每个阶段).{0,12}(?:审|看|确认|验收|过目)|先(?:给我|让我)?看(?:看)?(?:一下)?(?:角色|人物|第一[个张]?镜|首镜|样片|分镜|效果图)|\b(?:interactive mode|stage by stage|review each stage)\b/u.test(workflow);
  const review = /确认后再(?:拍|生成|执行|制作)|先把(?:方案|计划|剧本)(?:给我|发给我)|先(?:给我|让我|提交|做|出|看|写|拟|生成|提供|制定|准备|展示|讨论|列|设计|发我){0,4}(?:下|个|一[份下个版])?(?:审|确认|方案|规划|计划|脚本|剧本)|(?:等我|待我|给我|让我)(?:先)?(?:审核|确认|审批|过目|审一?遍)|\b(?:plan first|(?:show (?:me )?|review )(?:a |the )?(?:exact )?plan|wait for (?:my )?(?:review|approval))\b/u.test(workflow);
  const direct = /(?:直接|不用确认[，,]?|无需确认[，,]?)(?:给我|帮我|开始|去|把它)?(?:出片|生成|开拍|制作|执行|合成|剪辑|导出|拍)|\b(?:(?:generate|render|produce|execute) directly|skip (?:the )?review)\b/u.test(text);
  const selection:Selection = hold ? "plan_review" : staged ? "interactive" : review ? "plan_review" : direct ? "direct" : "agent";
  return {selection, offline, composeOnly};
}
