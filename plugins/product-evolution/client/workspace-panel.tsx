import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useRpc,
  useSubscription,
  useWorkspace,
  type PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import {
  CARD_KIND_LABELS,
  RULE_CATEGORY_LABELS,
  captureWorkspaceRpc,
  compoundRuleRpc,
  getStateRpc,
  isTriageOpenCard,
  subscribeStateRpc,
  syncRulesToRepoRpc,
  triggerCriticRpc,
  triggerDogfoodRpc,
  type EvolutionCard,
  type EvolutionRule,
} from "../shared/contracts.js";
import {
  ActionButton,
  StatusDot,
  cardDotColor,
  formatTimeAgo,
  useEvolutionStyles,
  verdictLabel,
} from "./styles.js";

const EMPTY_SUB_INPUT = {} as const;

function PendingItemRow({
  card,
  isFirst,
  theme,
  compact,
  navigation,
}: {
  card: EvolutionCard;
  isFirst: boolean;
  theme: PluginWorkspacePanelProps["theme"];
  compact: boolean;
  navigation: PluginWorkspacePanelProps["navigation"];
}) {
  const s = useEvolutionStyles(theme, compact);
  const openAgent = useCallback(() => {
    if (card.sourceAgentId) navigation?.openAgent({ agentId: card.sourceAgentId });
  }, [card.sourceAgentId, navigation]);

  const metaParts = [CARD_KIND_LABELS[card.kind], formatTimeAgo(card.updatedAt)];
  if (card.critic) metaParts.push(`${verdictLabel(card.critic.verdict)} ${card.critic.score}分`);

  return (
    <View style={isFirst ? s.groupedRow : s.groupedRowBorder}>
      <View style={s.rowCenter}>
        <StatusDot color={cardDotColor(theme, card)} size={7} />
        <Text style={s.rowTitleFlex} numberOfLines={1}>
          {card.title}
        </Text>
      </View>
      <Text style={s.bodySecondary} numberOfLines={2}>
        {card.summary}
      </Text>
      <View style={s.rowBetween}>
        <Text style={s.meta}>{metaParts.join(" · ")}</Text>
        {card.sourceAgentId && navigation?.openAgent ? (
          <ActionButton
            theme={theme}
            compact={compact}
            label="看会话"
            variant="ghost"
            size="sm"
            onPress={openAgent}
          />
        ) : null}
      </View>
    </View>
  );
}

function ActiveRuleRow({
  rule,
  isFirst,
  theme,
  compact,
}: {
  rule: EvolutionRule;
  isFirst: boolean;
  theme: PluginWorkspacePanelProps["theme"];
  compact: boolean;
}) {
  const s = useEvolutionStyles(theme, compact);
  return (
    <View style={isFirst ? s.groupedRow : s.groupedRowBorder}>
      <Text style={s.rowTitle}>{rule.title}</Text>
      <Text style={s.bodySecondary}>{rule.ruleText}</Text>
      <Text style={s.meta}>
        {rule.scope === "global" ? "全部项目" : "本项目"} · {RULE_CATEGORY_LABELS[rule.category]}
      </Text>
    </View>
  );
}

export function EvolutionWorkspacePanel({
  workspaceId,
  theme,
  layout,
  navigation,
}: PluginWorkspacePanelProps) {
  const workspace = useWorkspace(workspaceId);
  const queryClient = useQueryClient();
  const toast = useToast();
  const s = useEvolutionStyles(theme, layout.compact);

  const fetchState = useRpc(getStateRpc);
  const captureWorkspace = useRpc(captureWorkspaceRpc);
  const triggerCritic = useRpc(triggerCriticRpc);
  const triggerDogfood = useRpc(triggerDogfoodRpc);
  const compoundRule = useRpc(compoundRuleRpc);
  const syncRules = useRpc(syncRulesToRepoRpc);

  const [quickRule, setQuickRule] = useState("");
  const projectKey = workspace?.projectRootPath;

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: ["product-evolution", "workspace", projectKey],
    });
  }, [queryClient, projectKey]);

  useSubscription(subscribeStateRpc, EMPTY_SUB_INPUT, invalidate);

  const query = useQuery({
    queryKey: ["product-evolution", "workspace", projectKey ?? "none"],
    enabled: Boolean(projectKey),
    queryFn: () => fetchState({ projectKey: projectKey! }),
  });

  const captureMutation = useMutation({
    mutationFn: () => captureWorkspace({ workspaceId }),
    onSuccess: () => {
      toast.show("已收进「AI 助理 → 待拍板」", { variant: "success" });
      invalidate();
    },
    onError: (err) => toast.error(err.message),
  });

  const criticMutation = useMutation({
    mutationFn: () => triggerCritic({ workspaceId, cwd: workspace?.directory }),
    onSuccess: (res) => {
      toast.show(res.message, { variant: "info" });
      invalidate();
    },
    onError: (err) => toast.error(err.message),
  });

  const dogfoodMutation = useMutation({
    mutationFn: () =>
      triggerDogfood({
        projectKey: projectKey!,
        projectName: workspace?.projectDisplayName ?? undefined,
      }),
    onSuccess: (res) => {
      toast.show(res.message, { variant: "info" });
      invalidate();
    },
    onError: (err) => toast.error(err.message),
  });

  const ruleMutation = useMutation({
    mutationFn: () =>
      compoundRule({
        projectKey: projectKey!,
        projectName: workspace?.projectDisplayName ?? undefined,
        text: quickRule.trim(),
        scope: "project",
        autoApprove: true,
      }),
    onSuccess: (res) => {
      toast.show(res.message, { variant: "success" });
      setQuickRule("");
      invalidate();
    },
    onError: (err) => toast.error(err.message),
  });

  const syncMutation = useMutation({
    mutationFn: () => syncRules({ projectKey: projectKey! }),
    onSuccess: (res) => {
      toast.show(`已写入 ${res.ruleCount} 条要求到项目文件`, { variant: "success" });
    },
    onError: (err) => toast.error(err.message),
  });

  const onRunCritic = useCallback(() => criticMutation.mutate(), [criticMutation]);
  const onRunDogfood = useCallback(() => dogfoodMutation.mutate(), [dogfoodMutation]);
  const onCapture = useCallback(() => captureMutation.mutate(), [captureMutation]);
  const onSync = useCallback(() => syncMutation.mutate(), [syncMutation]);
  const onAddRule = useCallback(() => ruleMutation.mutate(), [ruleMutation]);

  if (!workspace || !projectKey) {
    return (
      <View style={s.pad16}>
        <Text style={s.bodySecondary}>当前工作区尚未就绪。</Text>
      </View>
    );
  }

  const data = query.data;
  const pendingCards = (data?.cards ?? []).filter(isTriageOpenCard);
  const activeRules = (data?.rules ?? []).filter((rule) => rule.enabled);

  return (
    <ScrollView contentContainerStyle={s.panelScrollContent}>
      <View style={s.colGap4}>
        <Text style={s.detailTitle}>{workspace.projectDisplayName}</Text>
        <Text style={s.meta}>
          {pendingCards.length} 项待拍板 · {activeRules.length} 条要求生效中
        </Text>
      </View>

      <View style={s.rowWrap}>
        <ActionButton
          theme={theme}
          compact={layout.compact}
          label={criticMutation.isPending ? "复核中…" : "让 AI 先把关"}
          icon="ShieldCheck"
          variant="primary"
          disabled={criticMutation.isPending}
          onPress={onRunCritic}
        />
        <ActionButton
          theme={theme}
          compact={layout.compact}
          label={dogfoodMutation.isPending ? "启动中…" : "巡检项目"}
          icon="Radar"
          variant="secondary"
          disabled={dogfoodMutation.isPending}
          onPress={onRunDogfood}
        />
        <ActionButton
          theme={theme}
          compact={layout.compact}
          label="收进待拍板"
          icon="Inbox"
          variant="ghost"
          disabled={captureMutation.isPending}
          onPress={onCapture}
        />
        <ActionButton
          theme={theme}
          compact={layout.compact}
          label="写入项目文件"
          icon="Download"
          variant="ghost"
          disabled={syncMutation.isPending}
          onPress={onSync}
        />
      </View>

      <View style={s.colGap8}>
        <Text style={s.sectionHeading}>记一条本项目要求</Text>
        <View style={s.groupedCard}>
          <View style={s.groupedRowGap12}>
            <TextInput
              multiline
              value={quickRule}
              onChangeText={setQuickRule}
              placeholder="写下想让所有 AI 自动记住的习惯或红线…"
              placeholderTextColor={theme.colors.foregroundMuted}
              style={s.inputMultiline}
            />
            <View style={s.rowBetween}>
              <Text style={s.meta}>新会话自动带入</Text>
              <ActionButton
                theme={theme}
                compact={layout.compact}
                label={ruleMutation.isPending ? "保存中…" : "记住并生效"}
                variant="secondary"
                size="sm"
                disabled={ruleMutation.isPending || !quickRule.trim()}
                onPress={onAddRule}
              />
            </View>
          </View>
        </View>
      </View>

      <View style={s.colGap8}>
        <Text style={s.sectionHeading}>本项目待拍板（{pendingCards.length}）</Text>
        {pendingCards.length === 0 ? (
          <Text style={s.bodySecondary}>
            暂时没有待拍板项。点上方「让 AI 先把关」即可复核当前改动。
          </Text>
        ) : (
          <View style={s.groupedCard}>
            {pendingCards.slice(0, 6).map((card, index) => (
              <PendingItemRow
                key={card.id}
                card={card}
                isFirst={index === 0}
                theme={theme}
                compact={layout.compact}
                navigation={navigation}
              />
            ))}
          </View>
        )}
      </View>

      {activeRules.length > 0 ? (
        <View style={s.colGap8}>
          <Text style={s.sectionHeading}>生效中的要求（{activeRules.length}）</Text>
          <View style={s.groupedCard}>
            {activeRules.slice(0, 10).map((rule, index) => (
              <ActiveRuleRow
                key={rule.id}
                rule={rule}
                isFirst={index === 0}
                theme={theme}
                compact={layout.compact}
              />
            ))}
          </View>
        </View>
      ) : null}
    </ScrollView>
  );
}
