# 产品自进化引擎（Product Evolution）

ClawMuse 可选内置插件（默认关闭，随时启停或拆接）。目标是将日常打磨产品的交互从「翻列表 + 人工找问题 + 重复打字纠偏」升级为「证据驱动收件箱 + 主动巡检 + 独立 Critic 拦截 + 跨模型规则复利」。

## 提供的能力

1. **进化收件箱（侧边栏底部入口 + 全屏页面）**：
   - 自动采集有 Git 改动或执行失败的回合，汇总分支、改动文件、`diff --stat`、检查结果与 Critic 评分。
   - 一键操作：`确认验收`、`打回修改并同时沉淀规则`、`独立 Critic 核验`、`派发独立 worktree 修复`、`丢弃并记录原因（回灌后续巡检偏好）`。
2. **决策雷达侧边栏视图（可选）**：
   - 在「设置 → 侧边栏 → 侧边栏视图」选择「进化决策视图」，按 **需立刻介入（权限/失败） → 待验收成果 → 后台推进中 → 近期已完成** 跨项目聚合工作区；随时可切回默认列表。
3. **自主 Dogfooding 巡检官（Active Sensor）**：
   - 后台只读运行，自动读取仓库根目录 `.clawmuse/journeys.md`（若存在）、`package.json` 脚本、已生效进化规则以及你近期丢弃过的提案方向，避开噪音、直击真实产品体验缺口。
   - 可手动点击按钮、执行 `/dogfood [重点]`，或在设置中开启定时巡检。
4. **独立 L2 Critic 审阅与自动返工**：
   - 独立只读审阅当前改动与进化规则，输出 0–100 评分、结论（`pass` / `needs_work` / `needs_decision`）和带文件定位的缺陷列表。
   - 开启「Critic 未通过时自动打回」后，明确缺陷会自动打回原会话在限定轮数内自修。
5. **跨模型 Compound 规则库 + Auto-Dream 整理 + 快照回滚**：
   - 规则通过 `agent.open.before` 自动注入 Claude Code / Codex / Pi / Antigravity 等所有新会话，也可一键同步写入 `<repo>/.clawmuse/evolution-rules.md`。
   - Auto-Dream 支持去重归并重复规则并提炼 `.agents/skills/<slug>/SKILL.md` 草案。
   - 每次规则变更和整理前都会保存修订快照，支持一键回滚防漂移。

## 快捷入口

- **斜杠命令**：`/evolve-rule [描述]`、`/critic [重点]`、`/dogfood [重点]`
- **Command Center**：打开进化收件箱、运行 Auto-Dream、发起 Dogfooding 巡检、发起独立 Critic、采集当前工作区
- **工作区 / Explorer 侧边面板**：「产品自进化」面板

## 默认安全与费用边界

- 默认**关闭**，需在「设置 → 插件」手动启用。
- 启用后默认仅开启本地 Git 采集与已有规则注入（零额外模型调用）。
- 自动 Critic、自动打回返工、定时 Dogfooding 与 Auto-Dream 自动触发均默认为**关闭 / 手动触发**，由你在插件设置中显式开启。
- 可在目标项目添加 `.clawmuse/journeys.md` 描述核心用户旅程，显著提升 Dogfooding 巡检准确度。
