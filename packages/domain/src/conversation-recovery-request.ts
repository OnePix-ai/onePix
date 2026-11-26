/** Only an unambiguous recovery instruction may reuse a retained host operation.
 * Questions, negation and additional requirements go to the Agent unchanged.
 */
export function isConversationRecoveryRequest(message: string): boolean {
  const normalized = message.trim().toLocaleLowerCase("en-US")
    .replace(/[。！!．.]+$/u, "")
    .replace(/^(?:请|麻烦|please\s+)/u, "")
    .trim();
  return /^(?:继续(?:任务|制作)?|重试(?:原操作|上个操作|上次操作)?|恢复(?:原操作|原规划|任务)?|再试(?:一次|下)|continue(?:\s+(?:(?:the\s+)?task|creation))?|retry(?:\s+(?:the\s+)?(?:original\s+operation|last\s+operation))?|resume(?:\s+(?:the\s+)?task)?)$/u.test(normalized);
}
