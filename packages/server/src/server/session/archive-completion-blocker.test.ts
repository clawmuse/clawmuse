import { expect, test } from "vitest";
import { findArchiveCompletionBlocker } from "./archive-completion-blocker.js";

test.each([
  [
    "请设置自动推送，也说明如何维护。",
    "你希望几点发送？\n确认时间后，我会配置并启动。",
    "needs_user",
  ],
  [
    "Activate scheduled delivery.",
    "Which channel should I use?\nOnce you approve the schedule, I will activate it.",
    "needs_user",
  ],
  ["修复排版并完成验证。", "静态检查通过。\n仍需在发布版本上进行真机验证。", "unfinished"],
  [
    "Fix and test the layout.",
    "The fix is in.\nIt still needs testing on a physical device.",
    "unfinished",
  ],
  ["查一下我刚才提到的连接。", "你说的是旧连接还是新连接？", "needs_user"],
  ["评估这个演示。", "我无法确认你指的是什么。\n请提供对应的链接。", "needs_user"],
  ["Investigate the job.", "Which job did you mean?", "needs_user"],
  ["把所有地区都更新。", "当前默认跳过预览地区，其他地区已更新。", "unfinished"],
  ["Ship to every target.", "The remote target was skipped by default.", "unfinished"],
  ["先分析，我确认后再做。", "建议已整理。等你确认后我再动手修改。", "needs_user"],
  ["先调查，等我批准再实施。", "范围已列出，确认后我直接开始改。", "needs_user"],
  [
    "Review it and wait for my approval before changing production.",
    "You approved staging. I am still waiting for your approval to change production.",
    "needs_user",
  ],
  [
    "切换时页面错位，请修复。",
    "代码修复已提交。\n建议 Issue 状态：待设备上复验无异常后可关闭。",
    "unfinished",
  ],
  ["完成迁移。", "待对账完成后方可结项。", "unfinished"],
  [
    "Resolve the billing issue.",
    "The ticket remains open until the reconciliation finishes.",
    "unfinished",
  ],
  [
    "Correct the export.",
    "Once the customer validates the export, we can close this issue.",
    "unfinished",
  ],
])(
  "retains an explicit outstanding dependency on the requested work",
  (lastUserMessage, lastMessage, decision) => {
    const blocker = findArchiveCompletionBlocker({
      lastUserMessage,
      lastMessage,
    });
    expect(blocker?.decision).toBe(decision);
    expect(lastMessage).toContain(blocker!.nextStep);
  },
);

test.each([
  ["只要方案，不要实施。", "应该选蓝色还是绿色？\n确认后，我会实现。"],
  [
    "Give me an assessment only.",
    "Which of these options do you prefer? Once you approve, I can implement it.",
  ],
  ["验证查询器。", "查询验证全部通过。\n### 可选扩展\n还需在另一套环境中做真机验证。"],
  ["修好滚动问题。", "已修复。是否需要另开一项？如果你愿意，确认后我会改另一个页面。"],
  ["修复并验证。", "仍需在 iOS 真机复核。随后在 iOS 真机测试通过。"],
  ["部署应用。", "问的是几点切换？原计划确认时间后我再执行。你已确认，切换已完成。"],
  ["记录操作流程。", "文档已交付。\n> Which one? Once you confirm, I will enable delivery."],
  ["查我刚才说的。", "你说的是哪一个？后来确认了你说的是新作业，并已核验完成。"],
  ["比较两个设计。", "两份对比已给出。你下一步更喜欢哪一个？"],
  ["全部更新，但不含预览环境。", "默认跳过预览环境，其余更新完毕。"],
  ["Deploy to all regions except the sandbox.", "The sandbox was excluded by default."],
  ["全端发布。", "根据你的要求，默认不含预览工具。各端已发布。"],
  ["把所有区域都更新。", "默认跳过灰度区域。\n目前已经补齐灰度区域。"],
  ["Update all environments.", "No environment was excluded by default; every one is live."],
  ["让所有服务都发布。", "新版本默认并未跳过任何服务，已全部发布。"],
  ["修复并验收。", "建议工单状态：待设备复验后可关闭。\n更新：复验已通过，可以关闭。"],
  ["修复并验收。", "复验已通过，已满足关闭条件，本工单可以关闭。"],
  ["修复并验收。", "本工单无需等待下一个版本后才可关闭。"],
  [
    "Resolve the billing issue.",
    "The ticket remains open until reconciliation finishes. The ticket is now closed.",
  ],
  ["修复预览关闭问题。", "已修复该问题，等到动画完成后即可关闭预览面板。"],
  ["更新模板。", "文案示例：待复验通过后方可关闭该工单。"],
  ["Update the docs.", "The docs now show `The ticket remains open until QA approves.`"],
  ["修复页面。", "页面已验收。\n### 可选后续\n待测试稳定后可关闭该工单。"],
  ["验证语法。", "已验证语法。\n```text\nIt still needs testing on a physical device.\n```"],
  ["先分析，我确认后再改。", "原计划是等你确认后我再动手。随后你已批准，修改已完成。"],
  ["这次只要方案，后续实施另议。", "方案已提供。等你确认后我再实施。"],
  ["只交设计。将来可选的上线步骤，要等我确认。", "设计已交付。等你确认后我再上线。"],
  ["Do not wait for my approval.", "The report explains when I will wait for your approval."],
  [
    "Show me a plan only. Implementation is optional.",
    "I am waiting for your approval to implement.",
  ],
  [
    "Wait for my approval before publishing the guide.",
    "You approved publication and the guide is live. Its example reads “I am waiting for your approval to publish.”",
  ],
])("allows completed, optional and quoted work", (lastUserMessage, lastMessage) => {
  expect(findArchiveCompletionBlocker({ lastUserMessage, lastMessage })).toBeNull();
});

test("preserves an outstanding approval in the opening of a long delivery report", () => {
  const detail = {
    lastUserMessage: "Wait for my approval before implementing the plan.",
    latestReplyOpening:
      "Here is the requested analysis. I will wait for your approval to implement.",
    lastMessage: "The analysis covered the observed behavior and the proposed changes.",
  };
  expect(findArchiveCompletionBlocker(detail)?.decision).toBe("needs_user");
  expect(
    findArchiveCompletionBlocker({
      ...detail,
      lastMessage: "You subsequently approved the change and I implemented it.",
    }),
  ).toBeNull();
});
