import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import {
  useSubscription,
  type PluginClientContext,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import {
  captureWorkspaceRpc,
  compoundRuleRpc,
  runAutoDreamRpc,
  subscribeStateRpc,
  triggerCriticRpc,
  triggerDogfoodRpc,
} from "./shared/contracts.js";
import { EvolutionInboxScreen } from "./client/inbox-screen.js";
import { EvolutionSettings } from "./client/settings.js";
import { DecisionSidebarView } from "./client/sidebar-view.js";
import { EvolutionWorkspacePanel } from "./client/workspace-panel.js";

const EMPTY_SUB_INPUT = {} as const;

function formatInboxBadge(pendingCount: number, activeJobs: number): string | null {
  if (activeJobs > 0) return `处理中`;
  if (pendingCount > 0) return String(pendingCount);
  return null;
}

function InboxSidebarItem({ currentScreen, host, openScreen, theme }: PluginSidebarItemProps) {
  const [pendingCount, setPendingCount] = useState(0);
  const [activeJobs, setActiveJobs] = useState(0);

  const handleEvent = useCallback((event: { pendingCount: number; activeJobs: number }) => {
    setPendingCount(event.pendingCount);
    setActiveJobs(event.activeJobs);
  }, []);

  useSubscription(subscribeStateRpc, EMPTY_SUB_INPUT, handleEvent);

  const handlePress = useCallback(() => {
    openScreen({ screenId: "inbox" });
  }, [openScreen]);

  const badgeText = formatInboxBadge(pendingCount, activeJobs);
  const hostName = host.label.trim();
  const trailingGroupStyle = useMemo(
    () => ({
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 6,
      maxWidth: 156,
    }),
    [],
  );
  const hostLabelStyle = useMemo(
    () => ({
      color: theme.colors.foregroundMuted,
      fontSize: 11,
      flexShrink: 1,
    }),
    [theme.colors.foregroundMuted],
  );
  const badgeStyle = useMemo(
    () => ({
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: 999,
      backgroundColor: activeJobs > 0 ? theme.colors.accent : theme.colors.statusWarning,
    }),
    [activeJobs, theme.colors.accent, theme.colors.statusWarning],
  );
  const badgeTextStyle = useMemo(
    () => ({
      color: theme.colors.accentForeground,
      fontSize: 10,
      fontWeight: "600" as const,
    }),
    [theme.colors.accentForeground],
  );
  const trailing = useMemo(
    () =>
      hostName || badgeText ? (
        <View style={trailingGroupStyle}>
          {hostName ? (
            <Text style={hostLabelStyle} numberOfLines={1}>
              {hostName}
            </Text>
          ) : null}
          {badgeText ? (
            <View style={badgeStyle}>
              <Text style={badgeTextStyle}>{badgeText}</Text>
            </View>
          ) : null}
        </View>
      ) : null,
    [badgeStyle, badgeText, badgeTextStyle, hostLabelStyle, hostName, trailingGroupStyle],
  );

  return (
    <SidebarRow
      icon="Sparkles"
      label="AI 助理"
      active={currentScreen?.screenId === "inbox"}
      onPress={handlePress}
      trailing={trailing}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addScreen({
      id: "inbox",
      title: "AI 产品助理",
      Component: EvolutionInboxScreen,
    }),
    client.addSidebarFooterItem({
      id: "inbox",
      title: "AI 助理",
      Component: InboxSidebarItem,
    }),
    client.addSidebarView({
      id: "decision-radar",
      title: "按紧迫度分组",
      description: "按需介入、待验收、推进中与已完成聚合工作区，不用逐个翻找列表。",
      Component: DecisionSidebarView,
    }),
    client.addWorkspacePanel({
      id: "evolution",
      title: "AI 助理",
      icon: "Sparkles",
      locations: ["workspace", "explorer"],
      Component: EvolutionWorkspacePanel,
    }),
    client.addSettingsScreen({
      id: "settings",
      title: "AI 产品助理",
      icon: "Sparkles",
      Component: EvolutionSettings,
    }),
    client.addCommandCenterItem({
      id: "open-inbox",
      title: "打开 AI 产品助理",
      icon: "Sparkles",
      keywords: ["evolution", "inbox", "triage", "助理", "收件箱", "待拍板", "自进化"],
      context: "global",
      onSelect({ openScreen }) {
        openScreen({ screenId: "inbox" });
      },
    }),
    client.addCommandCenterItem({
      id: "run-auto-dream",
      title: "整理并去重我的要求库",
      icon: "Sparkles",
      keywords: ["dream", "memory", "compound", "整理", "经验库", "规则"],
      context: "global",
      async onSelect({ rpc, openScreen }) {
        await rpc(runAutoDreamRpc, {});
        openScreen({ screenId: "inbox" });
      },
    }),
    client.addCommandCenterItem({
      id: "run-dogfood",
      title: "让 AI 巡检当前项目找问题",
      icon: "Radar",
      keywords: ["dogfood", "qa", "inspect", "巡检", "找问题"],
      context: "workspace",
      async onSelect({ workspace, rpc, openScreen }) {
        await rpc(triggerDogfoodRpc, {
          projectKey: workspace.projectRootPath ?? workspace.directory,
          projectName: workspace.projectDisplayName ?? undefined,
        });
        openScreen({ screenId: "inbox" });
      },
    }),
    client.addCommandCenterItem({
      id: "run-critic",
      title: "让另一个 AI 先把关当前改动",
      icon: "ShieldCheck",
      keywords: ["critic", "review", "verify", "把关", "复核", "审阅"],
      context: "workspace",
      async onSelect({ workspace, rpc, openScreen }) {
        await rpc(triggerCriticRpc, {
          workspaceId: workspace.id,
          cwd: workspace.directory,
        });
        openScreen({ screenId: "inbox" });
      },
    }),
    client.addCommandCenterItem({
      id: "capture-workspace",
      title: "把当前改动收进待拍板",
      icon: "Inbox",
      keywords: ["capture", "triage", "采集", "待拍板"],
      context: "workspace",
      async onSelect({ workspace, rpc, openScreen }) {
        await rpc(captureWorkspaceRpc, { workspaceId: workspace.id });
        openScreen({ screenId: "inbox" });
      },
    }),
    client.addSlashCommand({
      name: "evolve-rule",
      description: "记住一条产品要求或避坑经验，后续所有模型自动遵守",
      argumentHint: "[要求内容，留空则从当前对话自动总结]",
      context: "agent",
      async onSubmit({ args, agent, workspace, rpc, openScreen }) {
        await rpc(compoundRuleRpc, {
          projectKey: workspace.projectRootPath ?? undefined,
          projectName: workspace.projectDisplayName ?? undefined,
          agentId: agent.id,
          text: args.trim() || undefined,
          scope: "project",
          autoApprove: false,
        });
        openScreen({ screenId: "inbox" });
      },
    }),
    client.addSlashCommand({
      name: "critic",
      description: "让另一个只读 AI 先帮你检查当前改动并打分",
      argumentHint: "[可选：重点检查什么]",
      context: "agent",
      async onSubmit({ args, agent, workspace, rpc, openScreen }) {
        await rpc(triggerCriticRpc, {
          workspaceId: workspace.id,
          agentId: agent.id,
          cwd: workspace.directory,
          focus: args.trim() || undefined,
        });
        openScreen({ screenId: "inbox" });
      },
    }),
    client.addSlashCommand({
      name: "dogfood",
      description: "后台只读巡检当前项目，主动发现体验和流程问题",
      argumentHint: "[可选：重点巡检的页面或功能]",
      context: "workspace",
      async onSubmit({ args, workspace, rpc, openScreen }) {
        await rpc(triggerDogfoodRpc, {
          projectKey: workspace.projectRootPath ?? workspace.directory,
          projectName: workspace.projectDisplayName ?? undefined,
          focus: args.trim() || undefined,
        });
        openScreen({ screenId: "inbox" });
      },
    }),
  ];

  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
