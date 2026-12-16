/** 重启前看系统提示词文件：标记写上了，或者当前原文里已经没有那两处旧拦截。 */
export function hostPromptKeepsInject(text) {
  const body = String(text || "");
  const identityMarked = body.includes("[dsh-purge] identity stripped");
  const injectMarked = body.includes("[dsh-purge] complete prompt keeps inject")
    || body.includes("[dsh-purge] complete prompt keeps waterfall inject");
  if (identityMarked && injectMarked) return true;
  if (!body.includes("system-prompt/assemble")) return false;
  const identityLeft = body.includes("You are an AI agent powered by DeepSeek Harness.");
  const dropsInject = (
    body.includes("if (completeSection !== void 0) presentation.sections = [completeSection];")
    || body.includes("transformed.sections : [completeSection]")
  ) && !body.includes("[dsh-purge]");
  return !identityLeft && !dropsInject;
}
