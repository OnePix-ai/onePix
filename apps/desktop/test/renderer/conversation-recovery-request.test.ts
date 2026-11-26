import { expect, it } from "vitest";
import { isConversationRecoveryRequest } from "@onepix/domain";

it.each(["继续", "请继续任务。", "重试原操作", "恢复原规划！", "再试一次", "Continue", "Continue creation", "Please continue creation!", "please retry the original operation.", "resume the task"])("recognizes an explicit conversation recovery request: %s", text => {
  expect(isConversationRecoveryRequest(text)).toBe(true);
});

it.each(["不要继续", "不要重试原操作", "继续，但把字幕改成红色", "重试原操作是什么意思？", "Please do not retry", "retry the original operation and change the character", "Continue creation?", "Continue creation and add subtitles", "", " "])("keeps clarification and changed intent in the normal Agent conversation: %s", text => {
  expect(isConversationRecoveryRequest(text)).toBe(false);
});
