import { useState, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { densityText } from "@/styles/density";
import { settingsStyles } from "@/styles/settings";

import { formatAgo, formatPct, formatResetLabel, formatRunsOutLabel } from "./format";
import type { UsageDisplay } from "./display";
import { accountForecasts } from "./forecast";
import {
  BREAKDOWN_COLORS,
  collectWindowDays,
  formatHistoryTokens as count,
  formatLocalDayKey,
  type HistoryRange,
  type HostDailyHistoryEntry,
} from "./history-model";
import { HistoryRangeControl } from "./history-range-control";
import { analyzeActivity, type ActivityFilter, type Ranking } from "./insights";
import { useRelativeTimeTick } from "./use-relative-time-tick";

function localized(zh: boolean, chinese: string, english: string) {
  return zh ? chinese : english;
}
export type UsageTab = "quota" | "usage" | "sessions" | "forecast";
export function useUsageTabs(): { value: UsageTab; label: string; testID: string }[] {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  return [
    { value: "quota", label: t("providerUsage.tabs.quota"), testID: "usage-view-tab-quota" },
    { value: "usage", label: t("providerUsage.tabs.usage"), testID: "usage-view-tab-usage" },
    {
      value: "sessions",
      label: localized(zh, "会话排行", "Sessions"),
      testID: "usage-view-tab-sessions",
    },
    {
      value: "forecast",
      label: localized(zh, "账号预测", "Forecast"),
      testID: "usage-view-tab-forecast",
    },
  ];
}

export function TokenMode({
  value,
  onChange,
}: {
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  const zh = useTranslation().i18n.language.startsWith("zh");
  const select = useCallback((key: string) => onChange(key === "net"), [onChange]);
  return (
    <SegmentedControl
      size="sm"
      value={value ? "net" : "all"}
      options={[
        { value: "all", label: localized(zh, "总 Token", "Total tokens"), testID: "usage-total" },
        {
          value: "net",
          label: localized(zh, "扣除缓存读取", "Exclude cache reads"),
          testID: "usage-net",
        },
      ]}
      onValueChange={select}
    />
  );
}

function Coverage({ hosts, zh }: { hosts: readonly HostDailyHistoryEntry[]; zh: boolean }) {
  const now = useRelativeTimeTick({ enabled: true });
  return (
    <View style={styles.group}>
      {hosts.map((host) => {
        const info = host.dailyUsage?.insights;
        const time = info ? formatAgo(new Date(info.collectedAt).toISOString(), now) : null;
        let status = localized(zh, "无小时明细", "No hourly detail");
        if (info) status = localized(zh, "采集于", "Collected");
        if (host.offline) status = localized(zh, "离线缓存", "Offline cache");
        return (
          <Text key={host.serverId} style={styles.note}>
            {[
              host.label,
              status,
              time,
              info?.archiveUnavailable ? localized(zh, "归档不可用", "Archive unavailable") : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        );
      })}
      <Text style={styles.note}>
        {localized(
          zh,
          "日志未提供可靠的账号标识，用量按主机统计。",
          "Logs omit reliable account IDs. Usage is grouped by host.",
        )}
      </Text>
    </View>
  );
}

export function SessionRanking({
  hosts,
  onClose,
}: {
  hosts: readonly HostDailyHistoryEntry[];
  onClose?: () => void;
}) {
  const zh = useTranslation().i18n.language.startsWith("zh");
  const [range, setRange] = useState<HistoryRange>(30);
  const [net, setNet] = useState(false);
  const [group, setGroup] = useState<"sessions" | "projects">("sessions");
  const [limit, setLimit] = useState(10);
  const [project, setProject] = useState<string | null>(null);
  const now = useRelativeTimeTick({ enabled: true });
  const data = analyzeActivity(hosts, { days: collectWindowDays(range, now), uncached: net });
  const selected = data.projects.find((row) => row.key === project);
  const rows = selected
    ? data.sessions.filter((row) => row.projectKey === selected.key)
    : data[group];
  const total = selected?.tokens ?? data.total;
  const selectGroup = useCallback((key: "sessions" | "projects") => {
    setGroup(key);
    setProject(null);
    setLimit(10);
  }, []);
  const back = useCallback(() => selectGroup("projects"), [selectGroup]);
  const more = useCallback(() => setLimit((value) => value + 20), []);
  const open = useCallback(
    (row: Ranking) => {
      if (group === "projects") {
        setGroup("sessions");
        setProject(row.key);
        setLimit(10);
        return;
      }
      const agentId = row.agentId;
      if (!agentId || row.offline) return;
      void import("@/utils/navigate-to-agent").then(({ navigateToAgent }) => {
        onClose?.();
        return navigateToAgent({ agentId, serverId: row.serverId, pin: true });
      });
    },
    [group, onClose],
  );
  return (
    <View style={[settingsStyles.card, styles.card]} testID="usage-ranking">
      <HistoryRangeControl value={range} onChange={setRange} testID="ranking-range" />
      <TokenMode value={net} onChange={setNet} />
      <SegmentedControl
        size="sm"
        fill
        options={[
          {
            value: "sessions",
            label: localized(zh, "按会话", "Sessions"),
            testID: "ranking-sessions",
          },
          {
            value: "projects",
            label: localized(zh, "按项目", "Projects"),
            testID: "ranking-projects",
          },
        ]}
        value={group}
        onValueChange={selectGroup}
      />
      {selected ? (
        <Button size="sm" variant="ghost" onPress={back}>
          {localized(zh, "返回项目 · ", "All projects · ") + selected.label}
        </Button>
      ) : null}
      <Text style={styles.title}>
        {count(total)} Token · {rows.length}{" "}
        {group === "sessions"
          ? localized(zh, "个会话", "sessions")
          : localized(zh, "个项目", "projects")}
      </Text>
      {data.incomplete ? (
        <Text style={styles.note}>
          {localized(
            zh,
            "明细不完整，仅统计已获取的记录。",
            "Partial detail. Only available records are ranked.",
          )}
        </Text>
      ) : null}
      {rows.slice(0, limit).map((row, index) => (
        <RankingRow
          key={row.key}
          row={row}
          index={index}
          open={open}
          bySession={group === "sessions"}
          zh={zh}
          total={total}
        />
      ))}
      {!rows.length ? (
        <Text style={styles.note}>
          {localized(zh, "此时间段没有可用会话明细。", "No session details for these dates.")}
        </Text>
      ) : null}
      {rows.length > limit ? (
        <Button size="sm" variant="ghost" onPress={more}>
          {localized(zh, "显示更多", "Show more")}
        </Button>
      ) : null}
      <Coverage hosts={hosts} zh={zh} />
    </View>
  );
}

function RankingRow({
  row,
  index,
  open,
  bySession,
  zh,
  total,
}: {
  row: Ranking;
  index: number;
  open: (row: Ranking) => void;
  bySession: boolean;
  zh: boolean;
  total: number;
}) {
  const canOpen = bySession && row.agentId && !row.offline;
  const projectName = row.project ?? localized(zh, "未知项目", "Unknown project");
  const name = bySession ? projectName + " · " + row.harness + " #" + row.label : projectName;
  const handleOpen = useCallback(() => open(row), [open, row]);
  const unavailable = row.offline
    ? localized(zh, "离线", "Offline")
    : localized(zh, "未关联", "Unlinked");
  const hint = bySession && !canOpen ? unavailable : "›";
  const share = total ? row.tokens / total : 0;
  return (
    <PressHighlight
      accessibilityRole="button"
      disabled={bySession && !canOpen}
      onPress={handleOpen}
      style={styles.group}
      highlightStyle={styles.pressed}
    >
      <View style={styles.line}>
        <Text style={styles.flexText} numberOfLines={2}>
          {index + 1}. {name}
        </Text>
        <Text style={styles.title}>
          {count(row.tokens)} · {formatPct(share * 100)}
        </Text>
      </View>
      <View style={styles.track}>
        <View style={[styles.fill, { width: `${100 * share}%` }]} />
      </View>
      <View style={styles.line}>
        <Text style={styles.note}>
          {row.host} · {row.last} · {row.calls} {localized(zh, "次调用", "calls")}
        </Text>
        <Text style={styles.note}>{hint}</Text>
      </View>
    </PressHighlight>
  );
}
function usd(value: number) {
  return value > 0 && value < 0.01 ? "<$0.01" : "$" + value.toFixed(2);
}

const hours = Array.from({ length: 24 }, (_, hour) => hour);
function HourBar({
  h,
  tokens,
  max,
  active,
  select,
}: {
  h: number;
  tokens: number;
  max: number;
  active: boolean;
  select: React.Dispatch<React.SetStateAction<number | null>>;
}) {
  const choose = useCallback(() => select((previous) => (previous === h ? null : h)), [select, h]);
  const height = max && tokens ? Math.max(2, Math.round((tokens / max) * 60)) : 0;
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityLabel={h + ":00 " + tokens + " tokens"}
      onPress={choose}
      style={styles.column}
      highlightStyle={styles.pressed}
    >
      <View
        style={[
          styles.bar,
          { height, backgroundColor: active ? BREAKDOWN_COLORS.output : BREAKDOWN_COLORS.input },
        ]}
      />
    </PressHighlight>
  );
}
function dayChange(hosts: readonly HostDailyHistoryEntry[], filter: ActivityFilter, last?: string) {
  if (!last) return null;
  const previous = new Date(last + "T12:00:00");
  previous.setDate(previous.getDate() - 1);
  const priorDay = formatLocalDayKey(previous.getTime());
  if (
    hosts.some(
      (host) => !host.dailyUsage?.days.includes(priorDay) || !host.dailyUsage.days.includes(last),
    )
  )
    return null;
  const today = analyzeActivity(hosts, { ...filter, days: [last] });
  const prior = analyzeActivity(hosts, { ...filter, days: [priorDay] });
  if (prior.incomplete || today.incomplete) return null;
  const delta = prior.total > 0 ? (today.total / prior.total - 1) * 100 : null;
  const changes = today.hours.map((n, h) => n - (prior.hours[h] ?? 0));
  const increase = Math.max(0, ...changes);
  return { delta, increase, hour: changes.indexOf(increase) };
}
function Comparison({
  hosts,
  filter,
  zh,
}: {
  hosts: readonly HostDailyHistoryEntry[];
  filter: ActivityFilter;
  zh: boolean;
}) {
  const last = filter.days.at(-1);
  const result = useMemo(() => dayChange(hosts, filter, last), [hosts, filter, last]);
  if (!result) return null;
  const { delta, hour, increase } = result;
  return (
    <View style={styles.group}>
      {delta !== null ? (
        <Text style={styles.note}>
          {last} {localized(zh, "较前一天", "vs previous day")} {delta >= 0 ? "+" : ""}
          {delta.toFixed(1)}% · {localized(zh, "按已采集日总量", "Recorded daily totals")}
        </Text>
      ) : null}
      {increase > 0 ? (
        <Text style={styles.note}>
          {last} {localized(zh, "较前一天增量最大", "Largest daily increase")} · {hour}:00 +
          {count(increase)} Token
        </Text>
      ) : null}
    </View>
  );
}
export function ActivityDetails({
  hosts,
  filter,
  zh,
}: {
  hosts: readonly HostDailyHistoryEntry[];
  filter: ActivityFilter;
  zh: boolean;
}) {
  const [expanded, setExpanded] = useState(false);

  const [hour, setHour] = useState<number | null>(null);
  const toggleArchive = useCallback(() => setExpanded((value) => !value), []);

  const data = useMemo(() => analyzeActivity(hosts, filter), [hosts, filter]);
  const last = filter.days.at(-1);
  const max = Math.max(...data.hours);
  const peak = hour ?? data.hours.indexOf(max);
  const maxCell = Math.max(...data.heat.flat());
  const weekdays = zh
    ? ["一", "二", "三", "四", "五", "六", "日"]
    : ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

  return (
    <>
      {data.incomplete ? (
        <Text style={styles.note}>
          {localized(
            zh,
            "部分明细缺失，以下仅含可用数据。",
            "Some details are unavailable. Figures below are partial.",
          )}
        </Text>
      ) : null}
      {data.calls > 0 ? (
        <View style={styles.section} testID="usage-hourly">
          <View style={styles.line}>
            <Text style={styles.title}>{localized(zh, "小时分布", "Hourly usage")}</Text>
            <Text style={styles.note}>
              {filter.days.length === 1 ? last : localized(zh, "所选日期合计", "Combined days")} ·{" "}
              {data.calls} {localized(zh, "次调用", "calls")}
            </Text>
          </View>
          <View style={styles.bars}>
            {hours.map((h) => (
              <HourBar
                key={h}
                h={h}
                tokens={data.hours[h] ?? 0}
                max={max}
                active={peak === h}
                select={setHour}
              />
            ))}
          </View>
          <View style={styles.line}>
            {["00", "06", "12", "18", "23"].map((t) => (
              <Text key={t} style={styles.note}>
                {t}
              </Text>
            ))}
          </View>
          <Text style={styles.body}>
            {hour === null ? localized(zh, "峰值 ", "Peak ") : ""}
            {peak}:00 · {count(data.hours[peak] ?? 0)} Token
          </Text>
          <Comparison hosts={hosts} filter={filter} zh={zh} />
          {filter.days.length > 1 ? (
            <View style={styles.group} testID="usage-heatmap">
              <Text style={styles.title}>
                {localized(zh, "每周热力图 · 主机当地时间", "Weekday heatmap · host time")}
              </Text>
              {data.heat.map((row, i) => (
                <View key={weekdays[i]} style={styles.heatRow}>
                  <Text style={styles.week}>{weekdays[i]}</Text>
                  {hours.map((h) => {
                    const n = row[h] ?? 0;
                    return (
                      <View
                        key={h}
                        accessibilityLabel={weekdays[i] + " " + h + ":00 " + n}
                        style={[
                          styles.cell,
                          n > 0 && {
                            backgroundColor: BREAKDOWN_COLORS.cacheRead,
                            opacity: 0.2 + 0.8 * Math.sqrt(n / maxCell),
                          },
                        ]}
                      />
                    );
                  })}
                </View>
              ))}
              <View style={styles.line}>
                <Text style={styles.note}>00</Text>
                <Text style={styles.note}>12</Text>
                <Text style={styles.note}>23</Text>
              </View>
            </View>
          ) : null}
          <CostAndEfficiency data={data} zh={zh} />
        </View>
      ) : null}
      {data.months.length ? (
        <View style={styles.section} testID="usage-archive">
          <Text style={styles.title}>
            {localized(
              zh,
              "月度归档 · 所选主机全部模型",
              "Monthly archive · all models on selected hosts",
            )}
          </Text>
          {data.months.slice(0, expanded ? undefined : 6).map(([month, n]) => (
            <View key={month} style={styles.line}>
              <Text style={styles.body}>{month}</Text>
              <Text style={styles.body}>{count(n)} Token</Text>
            </View>
          ))}
          {data.archiveIncomplete ? (
            <Text style={styles.note}>
              {localized(zh, "缺少缓存明细的月份已排除", "Months missing cache data are excluded")}
            </Text>
          ) : null}
          {data.months.length > 6 ? (
            <Button size="sm" variant="ghost" onPress={toggleArchive}>
              {expanded
                ? localized(zh, "收起", "Collapse")
                : localized(zh, "全部月份", "All months")}
            </Button>
          ) : null}
        </View>
      ) : null}
      <Coverage hosts={hosts} zh={zh} />
    </>
  );
}

function CostAndEfficiency({
  data,
  zh,
}: {
  data: ReturnType<typeof analyzeActivity>;
  zh: boolean;
}) {
  const [allModels, setAllModels] = useState(false);
  const toggleModels = useCallback(() => setAllModels((value) => !value), []);
  return (
    <>
      {" "}
      <Text style={styles.title}>
        {localized(zh, "费用 · 含缓存读写", "Cost · including cache")}
      </Text>
      {data.reportedCalls ? (
        <Text style={styles.body}>
          {localized(zh, "日志上报", "Reported")} {usd(data.reported)}
        </Text>
      ) : null}
      {data.estimatedCalls ? (
        <Text style={styles.body}>
          {localized(zh, "未上报部分 API 等价估算", "API estimate for unbilled calls")}{" "}
          {usd(data.estimated)}
        </Text>
      ) : null}
      {data.saved > 0 ? (
        <Text style={styles.body}>
          {localized(zh, "缓存读取预计节省", "Estimated cache savings")} {usd(data.saved)}
        </Text>
      ) : null}
      <Text style={styles.note}>
        {localized(
          zh,
          "按内置参考单价估算，实际账单以服务商为准。",
          "Reference rates only. Check your provider for billed amounts.",
        )}
      </Text>
      {data.unpriced.length ? (
        <Text style={styles.note}>
          {localized(zh, "未计价或缺少明细 · ", "Unpriced or incomplete · ")}
          {data.unpriced.join(", ")}
        </Text>
      ) : null}
      <Text style={styles.title}>{localized(zh, "模型效率", "Model efficiency")}</Text>
      {data.models.slice(0, allModels ? undefined : 5).map((m) => {
        const input = m.input + m.read + m.write;
        return (
          <View key={m.name} style={styles.group}>
            <Text style={styles.body}>
              {m.name} · {count(m.tokens / m.calls)} {localized(zh, "Token/次", "tokens/call")}
            </Text>
            <Text style={styles.note}>
              {m.calls} {localized(zh, "次调用", "calls")}
              {m.complete && input > 0
                ? " · " +
                  localized(zh, "缓存命中 ", "Cache ") +
                  formatPct((m.read / input) * 100) +
                  " · " +
                  localized(zh, "输出/次 ", "Output/call ") +
                  count(m.output / m.calls)
                : ""}
            </Text>
          </View>
        );
      })}
      {data.models.length > 5 ? (
        <Button variant="ghost" size="sm" onPress={toggleModels}>
          {allModels ? localized(zh, "收起", "Collapse") : localized(zh, "全部模型", "All models")}
        </Button>
      ) : null}
    </>
  );
}
export function ForecastPanel({
  views,
  display,
}: {
  views: Parameters<typeof accountForecasts>[0];
  display: UsageDisplay;
}) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const now = useRelativeTimeTick({ enabled: true });
  const rows = accountForecasts(views, now);
  const { showAccountEmail: showEmail, setShowAccountEmail } = display;
  const toggle = useCallback(
    () => setShowAccountEmail(!showEmail),
    [showEmail, setShowAccountEmail],
  );
  return (
    <View style={[settingsStyles.card, styles.card]} testID="usage-forecast">
      <View style={styles.line}>
        <Text style={styles.title}>{localized(zh, "账号建议", "Account recommendations")}</Text>
        <Button size="sm" variant="ghost" onPress={toggle}>
          {showEmail
            ? localized(zh, "隐藏邮箱", "Hide email")
            : localized(zh, "显示邮箱", "Show email")}
        </Button>
      </View>
      <Text style={styles.note}>
        {localized(
          zh,
          "优先使用预计能撑到重置、剩余额度较多且较早重置的账号。仅参考最新读数，不自动切换。",
          "Prefers fresh accounts with enough headroom until reset, more quota and earlier resets. No automatic switching.",
        )}
      </Text>
      {!rows.some((row) => row.recommended) ? (
        <Text style={styles.body}>
          {localized(zh, "暂无可推荐账号", "No recommendation available")}
        </Text>
      ) : null}
      {rows.map(({ entry, host, key, at, fresh, windows, recommended }, i) => {
        const name = entry.account.label;
        let status = localized(zh, "未知", "Unknown");
        if (at) status = localized(zh, "缓存", "Cached");
        if (fresh) status = localized(zh, "最新读数", "Recent");
        if (!host.isConnected) status = localized(zh, "离线缓存", "Offline cache");
        return (
          <View style={styles.section} key={key}>
            <View style={styles.line}>
              <Text style={styles.flexText}>
                {entry.sourceLabel} ·{" "}
                {name && (showEmail || !name.includes("@")) ? name : "#" + (i + 1)}
              </Text>
              {recommended ? (
                <Text style={styles.recommend}>{localized(zh, "推荐", "Recommended")}</Text>
              ) : null}
            </View>
            <Text style={styles.note}>
              {[host.label, status, at ? formatAgo(new Date(at).toISOString(), now, t) : null]
                .filter(Boolean)
                .join(" · ")}
            </Text>
            {!fresh || !windows.length ? (
              <Text style={styles.note}>
                {localized(zh, "等待新读数，暂不预测", "Awaiting a fresh reading")}
              </Text>
            ) : null}
            {fresh
              ? windows.map(({ window, pace, remaining, rate }) => {
                  const forecast =
                    pace.kind === "runsOut"
                      ? formatRunsOutLabel(pace.at, now, t)
                      : {
                          reached: localized(zh, "已用尽", "Exhausted"),
                          onTrack: localized(zh, "预计可用至重置", "On track"),
                          tight: localized(zh, "预计接近上限", "Tight"),
                          unknown: localized(zh, "数据不足", "Insufficient data"),
                        }[pace.kind];
                  let source: string | null = null;
                  if (pace.kind !== "unknown")
                    source = localized(
                      zh,
                      "按窗口均速或服务商预测",
                      "Window average or provider estimate",
                    );
                  if (rate)
                    source = localized(zh, "近期每小时 ", "Recent hourly ") + rate.toFixed(1) + "%";
                  return (
                    <View key={window.id} style={styles.group}>
                      <Text style={styles.body}>
                        {window.label} ·{" "}
                        {remaining === null
                          ? "—"
                          : localized(zh, "剩 ", "") +
                            formatPct(remaining) +
                            localized(zh, "", " left")}{" "}
                        · {forecast}
                      </Text>
                      <Text style={styles.note}>
                        {[formatResetLabel(window.resetsAt, false, now, t), source]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                    </View>
                  );
                })
              : null}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: { padding: theme.spacing[4], gap: theme.spacing[3] },
  section: {
    gap: theme.spacing[2],
    paddingTop: theme.spacing[3],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  group: { gap: theme.spacing[1] },
  line: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    flexWrap: "wrap",
  },
  title: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  body: { fontSize: theme.fontSize.sm, color: theme.colors.foreground },
  flexText: { fontSize: theme.fontSize.sm, flexShrink: 1, color: theme.colors.foreground },
  note: { ...densityText(theme, "footnote"), color: theme.colors.foregroundMuted, flexShrink: 1 },
  recommend: {
    fontSize: theme.fontSize.sm,
    color: BREAKDOWN_COLORS.cacheRead,
    fontWeight: theme.fontWeight.medium,
  },
  pressed: { backgroundColor: theme.colors.surface2 },
  bars: { flexDirection: "row", height: 64, gap: 2 },
  column: { flex: 1, justifyContent: "flex-end" },
  bar: { borderRadius: 2 },
  heatRow: { flexDirection: "row", alignItems: "center", gap: 2 },
  week: { width: 21, ...densityText(theme, "footnote"), color: theme.colors.foregroundMuted },
  cell: { height: 12, flex: 1, borderRadius: 2, backgroundColor: theme.colors.surface2 },
  track: { height: 4, borderRadius: 2, backgroundColor: theme.colors.surface2 },
  fill: { height: 4, borderRadius: 2, backgroundColor: BREAKDOWN_COLORS.input },
}));
