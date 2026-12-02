import type { AssistantTaskDetail } from "./voice/voice-assistant.js";

// These conjunctions look for an outstanding dependency in a delivery report. A
// question, a suggestion or the mention of testing alone does not establish one.
const confirmationBeforeAction =
  /请(?:你|您)?确认[^。！？\n]{0,50}后(?:再|才)|(?:确认|选择|授权)[^。！？\n]{0,35}后[，,\s]*我(?:们)?(?:才|再|就|可以|会)|\b(?:once|after) you (?:confirm|approve|choose)\b[^.!?\n]{0,60}\b(?:I|we) (?:can|will)\b/i;
const confirmationReceived =
  /(?:你|您)已(?:经)?(?:确认|批准|授权)|已收到(?:你|您)?的?(?:确认|批准|授权)|\b(?:you (?:have |already |subsequently )?(?:confirmed|approved)|approval (?:has been |was )received)\b/i;
const userRequiresApproval =
  /(?:等(?:待)?我(?:的)?(?:确认|批准|同意)|我(?:确认|批准|同意)(?:之?后|了)[，,\s]*(?:你)?再)|\b(?:wait for my (?:approval|confirmation|go-ahead)|(?:until|only (?:once|after)) I (?:approve|confirm))\b/i;
const waitingForUserApproval =
  /(?:确认|批准|同意)(?:之?后|了)[，,\s]*我(?:们)?(?:才|再|就|会|直接)|(?:我(?:们)?(?:仍在|还在|正在)?等(?:待)?)(?:你|您)的?(?:确认|批准|同意)|\b(?:I|we)(?:['’](?:m|re|ll)| (?:am|are|will)) (?:still )?wait(?:ing)? for your (?:approval|confirmation|go-ahead)\b|\b(?:once|after) you (?:confirm|approve)\b[^.!?\n]{0,60}\b(?:I|we)(?:['’]ll| will)\b/i;
const verificationRequest = /验证|验收|核验|实测|复测|\b(?:verify|validate|test)\b/i;
const outstandingEnvironmentCheck =
  /(?:仍需|尚需|还需|仍待|尚待)[^。！？\n]{0,100}(?:实机|真机|线上|生产环境)[^。！？\n]{0,20}(?:核验|验收|复核|验证|实测)|\bstill (?:needs?|requires?)\b[^.!?\n]{0,40}(?:(?:on-device|production) (?:validation|verification|testing)|(?:test(?:ed|ing)?|verif(?:ied|ication)|validat(?:ed|ion)) (?:in production|on (?:a |the )?(?:real |physical )?device))\b/i;
const environmentCheckFinished =
  /(?:已在|随后在)[^。！？\n]{0,40}(?:实机|真机|线上|生产环境)[^。！？\n]{0,35}(?:通过|验证完成)|\b(?:on-device|production) (?:test|check|validation) (?:has since |has |subsequently )?passed\b/i;
const explicitlyOptional =
  /可选|如果(?:你|您)?(?:愿意|感兴趣)|\b(?:optional|if you(?:'d| would) like)\b/i;
const adviceOnly =
  /(?:仅|只)(?:需要|需|要)?(?:提供|给出|做)?(?:方案|建议|评估|分析)|\b(?:advice|assessment|plan) only\b/i;
const asksWhichTarget =
  /(?:你|您)(?:具体|到底)?(?:指的|说的|提到的)[^。！？\n]{0,75}(?:哪个|哪一个|哪一项|哪一处|还是)[^。！？\n]{0,80}[?？]|\b(?:which\b[^?!.\n]{0,50}\b(?:did you mean|are you referring to)|did you mean\b[^?!.\n]{0,80}\bor\b)[^?!.\n]{0,70}\?/i;
const targetIdentified =
  /(?:现已|已经|最终|后来)(?:确定|确认|找到|定位)[^。！？\n]{0,35}(?:你|您)(?:说|指)|\b(?:now|since) (?:identified|found) (?:the|your)\b/i;
const cannotIdentifyTarget =
  /(?:不确定|(?:无法|不能|没法)(?:确定|判断|确认|定位))[^。！？\n]{0,50}(?:你|您)(?:说的|指的)|\b(?:not sure|cannot tell) (?:which|what)\b[^?!.\n]{0,50}\byou (?:mean|meant|are referring to)\b/i;
const asksForIdentifier =
  /(?:请(?:你|您)?(?:提供|发|告诉)|把[^。！？\n]{0,35}(?:发我|发给我))|\b(?:please|could you) (?:send|share|specify)\b/i;
const requestsWholeSet =
  /全端|(?:把|将|让)(?:全部|所有)|(?:全部|全都|都)(?:要|发|更新|处理|完成)|\b(?:release|ship|deploy|update|process) (?:to |across )?(?:all|every)\b/i;
const narrowsSet =
  /(?:不含|除外|排除|不需要|不用|不要)(?!遗漏|漏掉|漏发)|\b(?:except|excluding|skip)\b/i;
const excludesByDefault =
  /(?:默认|按惯例)[^。！？\n]{0,80}(?:不含|不包含|不包括|不在.{0,12}范围|未(?:纳入|包含|发布|覆盖)|跳过)|(?:未(?:纳入|包含|发布|覆盖)|不在.{0,12}范围|跳过)[^。！？\n]{0,60}(?:按默认|默认范围)|\b(?:excluded|skipped) by default\b|\bby default\b[^.!?\n]{0,60}\b(?:exclud(?:e|es|ed)|skip(?:ped|s)?)\b/i;
const userAgreedToExclusion =
  /(?:按(?:你|您)(?:确认|指定)的范围|根据(?:你|您)的要求|你已同意排除)|\b(?:at your request|as you (?:requested|agreed))\b/i;
const omissionCleared =
  /(?:现已|随后已?|已经)(?:补发|补齐|补上|全部覆盖)|\b(?:since|now) (?:included|shipped|added)\b/i;
const deniesExclusion =
  /(?:没有|并未|不会|无需)(?:再)?(?:跳过|排除)|\b(?:not|never) (?:excluded|skipped)\b|\bno\b[^.!?\n]{0,48}\b(?:was|is|were) (?:excluded|skipped)\b/i;
// Bind the pending condition to the disposition of the task itself. Closing a
// dialog or documenting how a future ticket should be closed is not a handoff.
const taskDisposition = /任务|工单|问题|缺陷|结单|结项|结案|归档|\b(?:issue|ticket|task)\b/i;
const waitingToClose =
  /(?:待|等到)[^。！？；\n]{1,110}(?:后|时)[，,\s]*(?:方可|才(?:可|能)|即可|可(?:以)?|再)(?:将[^。！？；\n]{1,25})?(?:关闭(?:(?:这项|该|本|此)?(?:任务|工单|问题|缺陷|issue))?(?=[。；;.!！\s]|$)|结单|结项|结案|归档)|\b(?:(?:issue|task|ticket)\s+(?:remains? open|cannot be closed)|can(?:not|'t) close (?:this|the|that) (?:issue|ticket|task)) until\b|\b(?:can|may) (?:be closed|close (?:this|the|that) (?:issue|ticket|task)) (?:only )?(?:once|after|when)\b|\bonce [^.!?\n]{1,90}\b(?:we|I) can close (?:this|the|that) (?:issue|ticket|task)\b/i;
const clearedCloseCondition =
  /(?:上述|关闭|归档|结单)条件(?:现已|已经|均已|已)(?:满足|达成)|(?:工单|问题|任务|缺陷)(?:现已|已经|已)(?:关闭|归档)|(?:现在|现已|现|已通过[，,]\s*)(?:可以|可)(?:关闭|归档|结单|结项)|\b(?:that condition (?:has been|is) met|(?:issue|ticket|task) (?:is now|has since been) (?:closed|ready to close))\b/i;

interface CompletionBlocker {
  decision: "needs_user" | "unfinished";
  completionEvidence: "";
  nextStep: string;
}

function laterText(lines: string[], index: number, match: RegExpExecArray): string {
  return [lines[index]!.slice(match.index + match[0].length), ...lines.slice(index + 1)].join("\n");
}

function scopeBlocker(request: string, lines: string[], index: number): CompletionBlocker | null {
  const line = lines[index]!;
  const target =
    asksWhichTarget.exec(line) ??
    (asksForIdentifier.test(lines.slice(index, index + 3).join("\n"))
      ? cannotIdentifyTarget.exec(line)
      : null);
  if (target && !targetIdentified.test(laterText(lines, index, target))) {
    return { decision: "needs_user", completionEvidence: "", nextStep: line.slice(0, 1000) };
  }
  if (!requestsWholeSet.test(request) || narrowsSet.test(request) || adviceOnly.test(request))
    return null;
  const omitted = excludesByDefault.exec(line);
  if (
    !omitted ||
    deniesExclusion.test(line) ||
    userAgreedToExclusion.test(line) ||
    omissionCleared.test(laterText(lines, index, omitted))
  )
    return null;
  return { decision: "unfinished", completionEvidence: "", nextStep: line.slice(0, 1000) };
}

function hasPendingClosure(lines: string[], index: number): boolean {
  const declaration = declarationText(lines[index]!);
  if (!taskDisposition.test(declaration)) return false;
  const pending = waitingToClose.exec(declaration);
  if (!pending) return false;
  if (/(?:无需|不必|不需要)(?:再?等)?\s*$/.test(declaration.slice(0, pending.index))) return false;
  const later = [
    declaration.slice(pending.index + pending[0].length),
    ...lines.slice(index + 1),
  ].join("\n");
  return !clearedCloseCondition.test(later);
}

function declarationText(line: string): string {
  const text = line.replace(/`[^`]*`|“[^”]*”|「[^」]*」|"[^"]*"/g, "").trim();
  return /(?:示例|例如|文案|模板|\bexample\b|\btemplate\b)[：:\s]/i.test(text) ? "" : text;
}

function approvalBlocker(request: string, report: string): CompletionBlocker | null {
  const gate = userRequiresApproval.exec(request);
  if (!gate || adviceOnly.test(request) || explicitlyOptional.test(request)) return null;
  if (
    /(?:无需|不用|不必|不需要|(?:do not|don't|no need to)\s*)$/i.test(request.slice(0, gate.index))
  ) {
    return null;
  }
  const lines = report.replace(/```[\s\S]*?(?:```|$)/g, "\n").split(/\r?\n/);
  let optionalSection = false;
  for (const [index, source] of lines.entries()) {
    const line = source.trim();
    if (/^#{1,6}\s/.test(line)) optionalSection = explicitlyOptional.test(line);
    if (optionalSection || explicitlyOptional.test(line) || line.startsWith(">")) continue;
    const declaration = declarationText(line);
    const pending = waitingForUserApproval.exec(declaration);
    if (!pending) continue;
    const later = [declaration.slice(pending.index + pending[0].length), ...lines.slice(index + 1)];
    if (!confirmationReceived.test(later.map(declarationText).join("\n"))) {
      return { decision: "needs_user", completionEvidence: "", nextStep: line.slice(0, 1000) };
    }
  }
  return null;
}

export function findArchiveCompletionBlocker(
  task: Pick<AssistantTaskDetail, "lastUserMessage" | "lastMessage" | "latestReplyOpening">,
): CompletionBlocker | null {
  const request = task.lastUserMessage ?? "";
  if (!task.lastMessage) return null;
  const approval = approvalBlocker(request, [task.latestReplyOpening, task.lastMessage].join("\n"));
  if (approval) return approval;
  const tail = task.lastMessage.replace(/```[\s\S]*?(?:```|$)/g, "\n").slice(-2400);
  const lines = tail
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith(">"));
  let optionalSection = false;
  for (const [index, line] of lines.entries()) {
    if (/^#{1,6}\s/.test(line)) optionalSection = explicitlyOptional.test(line);
    if (optionalSection || explicitlyOptional.test(line)) continue;
    const scope = scopeBlocker(request, lines, index);
    if (scope) return scope;
    if (adviceOnly.test(request)) continue;
    if (hasPendingClosure(lines, index)) {
      return { decision: "unfinished", completionEvidence: "", nextStep: line.slice(0, 1000) };
    }
    const confirmation = confirmationBeforeAction.exec(line);
    if (
      confirmation &&
      /[?？]/.test(lines.slice(Math.max(0, index - 5), index + 6).join("\n")) &&
      !confirmationReceived.test(laterText(lines, index, confirmation))
    ) {
      return { decision: "needs_user", completionEvidence: "", nextStep: line.slice(0, 1000) };
    }
    const verification = outstandingEnvironmentCheck.exec(line);
    if (
      verification &&
      verificationRequest.test(request) &&
      !environmentCheckFinished.test(laterText(lines, index, verification))
    ) {
      return { decision: "unfinished", completionEvidence: "", nextStep: line.slice(0, 1000) };
    }
  }
  return null;
}
