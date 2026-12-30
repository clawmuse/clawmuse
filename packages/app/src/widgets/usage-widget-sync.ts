import type { UsageDailyHistory } from "@getpaseo/protocol/messages";
import type { ClawMuseStatusUsage, ClawMuseStatusUsageWindow } from "@/clawmuse-status/summary";
import type { Agent } from "@/stores/session-store";
import { MANUAL_READING_TTL_MS } from "@/usage/model";
import { stripModelEffortSuffix } from "@/usage/model-family";
import type {
  AvailableUsageReport,
  UsageBalance,
  UsageReportEntry,
  UsageWindow,
} from "@/usage/types";

export type UsageWidgetLevel = "normal" | "warn" | "error";

export interface MobileUsageWidgetDetail {
  title: string;
  plan: string;
  rings: { fraction: number; color: string }[];
  bigValue: string;
  bigUnit: string;
  bigColor: string;
  bigCompact: boolean;
  bigCaption: string;
  legend: { label: string; color: string }[];
}

interface MobileUsageWidgetWindow {
  id?: string;
  period?: "session" | "weekly";
  label: string;
  remainingPercent: number;
  timeFraction?: number | null;
  color: string;
  resetsAtMs: number | null;
  unusedAtReset: boolean;
}

export interface MobileUsageWidgetSource {
  id: string;
  kind: "subscription" | "balance";
  name: string;
  providerLabel?: string;
  hostNames?: string[];
  logo: "claude" | "codex" | "antigravity" | "grok" | "kimi" | "cindy" | null;
  monogram: string;
  value: string | null;
  unit: string | null;
  label: string | null;
  sub?: string | null;
  level: UsageWidgetLevel;
  fill: number;
  reserve: boolean;
  emphasized: boolean;
  stale?: boolean;
  fetchedAtMs?: number | null;
  when: string;
  resetsAtMs: number | null;
  unusedAtReset?: boolean;
  detail?: MobileUsageWidgetDetail;
  windows?: MobileUsageWidgetWindow[];
}

export interface MobileUsageWidgetDay {
  /** Reported cost per harness: [claude-code, codex, pi, antigravity]. */
  money: number[];
  /** Paid API / extra usage cost for the day. */
  paid: number;
  costAvailable?: boolean;
  /** Total tokens per harness: [claude-code, codex, pi, antigravity]. */
  tokens: number[];
  /** Tokens per top model in `usage.models` order. */
  modelTokens?: number[];
  /** Optional non-cached input tokens for the day. */
  inputTokens?: number;
  /** Optional cache-read tokens for the day. */
  cacheReadTokens?: number;
  /** Optional cache-write tokens for the day. */
  cacheWriteTokens?: number;
  /** Optional output tokens for the day. */
  outputTokens?: number;
  /** Optional per-model breakdown arrays aligned with `modelTokens`. */
  modelInputTokens?: number[];
  modelCacheReadTokens?: number[];
  modelCacheWriteTokens?: number[];
  modelOutputTokens?: number[];
}

export interface MobileUsageWidgetModel {
  name: string;
  harness: string;
}

export interface MobileUsageWidgetSnapshot {
  version: 1;
  generatedAtMs: number;
  updatedAtMs: number | null;
  locale: string;
  moneySymbol: string;
  sources: MobileUsageWidgetSource[];
  usage: {
    scope: "all" | "local";
    days: string[];
    daily: MobileUsageWidgetDay[];
    models?: MobileUsageWidgetModel[];
  };
  strings: Record<string, string>;
}

export interface UsageWidgetComputer {
  id: string;
  name: string;
}

export type UsageWidgetState =
  | {
      kind: "snapshot";
      receivedAtMs: number;
      deviceName: string;
      snapshot: MobileUsageWidgetSnapshot;
    }
  | {
      kind: "update-desktop";
      receivedAtMs: number;
      deviceName: string;
    };

export interface UsageWidgetStore {
  version: 2;
  /** Computer shown when a widget is set to "Automatic". */
  autoDeviceId: string | null;
  /** Known computers for the widget edit sheet. */
  computers: UsageWidgetComputer[];
  states: Record<string, UsageWidgetState>;
}

export const AUTO_USAGE_WIDGET_DEVICE_ID = "auto";

export const EMPTY_USAGE_WIDGET_STORE: UsageWidgetStore = {
  version: 2,
  autoDeviceId: null,
  computers: [],
  states: {},
};

const MAX_USAGE_WIDGET_STATE_AGE_MS = 7 * 24 * 60 * 60_000;
const MERGED_HISTORY_DAYS = 30;

export function parseUsageWidgetStore(raw: string | null): UsageWidgetStore {
  if (!raw) return EMPTY_USAGE_WIDGET_STORE;
  try {
    const parsed = JSON.parse(raw) as Partial<UsageWidgetStore>;
    if (
      parsed.version !== 2 ||
      !parsed.states ||
      typeof parsed.states !== "object" ||
      !Array.isArray(parsed.computers)
    ) {
      return EMPTY_USAGE_WIDGET_STORE;
    }
    return {
      version: 2,
      autoDeviceId: typeof parsed.autoDeviceId === "string" ? parsed.autoDeviceId : null,
      computers: parsed.computers.filter((item): item is UsageWidgetComputer =>
        Boolean(
          item &&
          typeof item.id === "string" &&
          item.id !== AUTO_USAGE_WIDGET_DEVICE_ID &&
          typeof item.name === "string",
        ),
      ),
      states: Object.fromEntries(
        Object.entries(parsed.states).filter(([, state]) => {
          if (
            !state ||
            typeof state.deviceName !== "string" ||
            !Number.isFinite(state.receivedAtMs)
          )
            return false;
          if (state.kind === "update-desktop") return true;
          return (
            state.kind === "snapshot" &&
            state.snapshot?.version === 1 &&
            Array.isArray(state.snapshot.sources) &&
            Array.isArray(state.snapshot.usage?.daily) &&
            Array.isArray(state.snapshot.usage?.days)
          );
        }),
      ),
    };
  } catch {
    return EMPTY_USAGE_WIDGET_STORE;
  }
}

function orderedComputerStateEntries(input: {
  states: Readonly<Record<string, UsageWidgetState>>;
  computers: readonly UsageWidgetComputer[];
  preferredDeviceId?: string | null;
}): { id: string; state: UsageWidgetState }[] {
  const { states, computers, preferredDeviceId } = input;
  const orderedIds: string[] = [];
  const seen = new Set<string>();
  const addId = (id: string | null | undefined) => {
    if (!id || id === AUTO_USAGE_WIDGET_DEVICE_ID || seen.has(id) || !states[id]) return;
    seen.add(id);
    orderedIds.push(id);
  };
  addId(preferredDeviceId);
  for (const computer of computers) {
    addId(computer.id);
  }
  const remainingIds = Object.keys(states)
    .filter((id) => id !== AUTO_USAGE_WIDGET_DEVICE_ID && !seen.has(id))
    .sort((a, b) => (states[b]?.receivedAtMs ?? 0) - (states[a]?.receivedAtMs ?? 0));
  for (const id of remainingIds) {
    addId(id);
  }
  return orderedIds.map((id) => ({ id, state: states[id]! }));
}

interface MergedSourceRecord {
  deviceId: string;
  source: MobileUsageWidgetSource;
  updatedAtMs: number;
}

function shouldReplaceMergedSource(
  existing: MergedSourceRecord,
  candidate: MergedSourceRecord,
): boolean {
  if (existing.source.kind === "balance" && candidate.source.kind === "balance") {
    const existingValue = Number(existing.source.value);
    const candidateValue = Number(candidate.source.value);
    const existingPositive = Number.isFinite(existingValue) && existingValue > 0;
    const candidatePositive = Number.isFinite(candidateValue) && candidateValue > 0;
    if (candidatePositive !== existingPositive) {
      return candidatePositive;
    }
  }
  const existingStale = existing.source.stale === true;
  const candidateStale = candidate.source.stale === true;
  if (existingStale !== candidateStale) {
    return !candidateStale;
  }
  const existingFetched = existing.source.fetchedAtMs ?? existing.updatedAtMs;
  const candidateFetched = candidate.source.fetchedAtMs ?? candidate.updatedAtMs;
  return candidateFetched > existingFetched;
}

function mergeHostNames(
  first: readonly string[] | undefined,
  second: readonly string[] | undefined,
): string[] | undefined {
  const merged: string[] = [];
  for (const list of [first, second]) {
    if (!list) continue;
    for (const raw of list) {
      const name = raw.trim();
      if (name && !merged.includes(name)) merged.push(name);
    }
  }
  return merged.length > 0 ? merged : undefined;
}

function upsertMergedSource(
  map: Map<string, MergedSourceRecord>,
  key: string,
  candidate: MergedSourceRecord,
): void {
  const existing = map.get(key);
  if (!existing) {
    map.set(key, candidate);
    return;
  }
  const emphasized = existing.source.emphasized || candidate.source.emphasized;
  const hostNames = mergeHostNames(existing.source.hostNames, candidate.source.hostNames);
  if (shouldReplaceMergedSource(existing, candidate)) {
    const nextSource: MobileUsageWidgetSource = {
      ...candidate.source,
      emphasized,
      ...(hostNames ? { hostNames } : {}),
    };
    map.set(key, {
      deviceId: candidate.deviceId,
      source: nextSource,
      updatedAtMs: candidate.updatedAtMs,
    });
    return;
  }
  const hostNamesChanged =
    (hostNames?.length ?? 0) !== (existing.source.hostNames?.length ?? 0) ||
    (hostNames?.some((name, idx) => existing.source.hostNames?.[idx] !== name) ?? false);
  if (emphasized !== existing.source.emphasized || hostNamesChanged) {
    map.set(key, {
      ...existing,
      source: {
        ...existing.source,
        emphasized,
        ...(hostNames ? { hostNames } : {}),
      },
    });
  }
}

function assignUniqueMergedSourceIds(
  records: readonly MergedSourceRecord[],
): MobileUsageWidgetSource[] {
  const usedIds = new Set<string>();
  const result: MobileUsageWidgetSource[] = [];
  for (const { deviceId, source } of records) {
    let uniqueId = source.id;
    if (usedIds.has(uniqueId)) {
      uniqueId = `${deviceId}:${source.id}`;
      let suffix = 2;
      while (usedIds.has(uniqueId)) {
        uniqueId = `${deviceId}:${source.id}:${suffix}`;
        suffix += 1;
      }
    }
    usedIds.add(uniqueId);
    result.push(uniqueId === source.id ? source : { ...source, id: uniqueId });
  }
  return result;
}

function extractSourceGroupKey(sourceId: string): string | null {
  const marker = ":group:";
  const index = sourceId.lastIndexOf(marker);
  if (index < 0) return null;
  const slug = sourceId
    .slice(index + marker.length)
    .trim()
    .toLowerCase();
  return slug || null;
}

function mergeWidgetSources(
  entries: readonly {
    id: string;
    state: Extract<UsageWidgetState, { kind: "snapshot" }>;
  }[],
): MobileUsageWidgetSource[] {
  const subscriptions = new Map<string, MergedSourceRecord>();
  const balances = new Map<string, MergedSourceRecord>();

  for (const entry of entries) {
    const updatedAtMs = entry.state.snapshot.updatedAtMs ?? entry.state.snapshot.generatedAtMs;
    const fallbackHostNames = entry.state.deviceName.trim() ? [entry.state.deviceName.trim()] : [];
    for (const rawSource of entry.state.snapshot.sources) {
      const hostNames = mergeHostNames(rawSource.hostNames, fallbackHostNames);
      const source = hostNames ? { ...rawSource, hostNames } : rawSource;
      const normalizedName = source.name.trim().toLowerCase();
      const candidate: MergedSourceRecord = { deviceId: entry.id, source, updatedAtMs };
      if (source.kind === "subscription") {
        // A provider name or the hash of a default home directory can be identical
        // on unrelated hosts when a login probe fails.
        const anonymous = !normalizedName.includes("@");
        const account = anonymous ? [entry.id, source.id] : normalizedName;
        const groupKey = extractSourceGroupKey(source.id);
        const key = JSON.stringify([source.logo ?? source.providerLabel, account, groupKey]);
        upsertMergedSource(subscriptions, key, candidate);
      } else {
        const key = `${source.logo ?? ""}:${normalizedName}:${(source.unit ?? "").trim().toLowerCase()}`;
        upsertMergedSource(balances, key, candidate);
      }
    }
  }

  return assignUniqueMergedSourceIds([...subscriptions.values(), ...balances.values()]);
}

interface ModelTotalRecord {
  name: string;
  harness: string;
  byDay: number[];
  inputByDay: number[];
  cacheReadByDay: number[];
  cacheWriteByDay: number[];
  outputByDay: number[];
  total: number;
}

function createZeroNumbers(length: number): number[] {
  return Array.from({ length }, () => 0);
}

function dayHasBreakdown(day: MobileUsageWidgetDay): boolean {
  return (
    day.inputTokens !== undefined &&
    day.cacheReadTokens !== undefined &&
    day.cacheWriteTokens !== undefined &&
    day.outputTokens !== undefined
  );
}

function dayHasModelBreakdown(day: MobileUsageWidgetDay, expectedLength: number): boolean {
  return (
    day.modelInputTokens?.length === expectedLength &&
    day.modelCacheReadTokens?.length === expectedLength &&
    day.modelCacheWriteTokens?.length === expectedLength &&
    day.modelOutputTokens?.length === expectedLength
  );
}

function addAt(target: number[], index: number, value: number | undefined): void {
  if (!value) return;
  target[index] = (target[index] ?? 0) + value;
}

function addDayBreakdownToArrays(
  day: MobileUsageWidgetDay,
  dayIdx: number,
  targets: {
    inputByDay: number[];
    cacheReadByDay: number[];
    cacheWriteByDay: number[];
    outputByDay: number[];
  },
): void {
  if (!dayHasBreakdown(day)) return;
  addAt(targets.inputByDay, dayIdx, day.inputTokens);
  addAt(targets.cacheReadByDay, dayIdx, day.cacheReadTokens);
  addAt(targets.cacheWriteByDay, dayIdx, day.cacheWriteTokens);
  addAt(targets.outputByDay, dayIdx, day.outputTokens);
}

function addModelSlotBreakdownToArrays(
  day: MobileUsageWidgetDay,
  slotIdx: number,
  dayIdx: number,
  targets: {
    inputByDay: number[];
    cacheReadByDay: number[];
    cacheWriteByDay: number[];
    outputByDay: number[];
  },
): void {
  addAt(targets.inputByDay, dayIdx, day.modelInputTokens?.[slotIdx]);
  addAt(targets.cacheReadByDay, dayIdx, day.modelCacheReadTokens?.[slotIdx]);
  addAt(targets.cacheWriteByDay, dayIdx, day.modelCacheWriteTokens?.[slotIdx]);
  addAt(targets.outputByDay, dayIdx, day.modelOutputTokens?.[slotIdx]);
}

function getOrCreateModelRecord(
  modelTotals: Map<string, ModelTotalRecord>,
  model: MobileUsageWidgetModel,
  dayCount: number,
): ModelTotalRecord {
  const normalizedName = stripModelEffortSuffix(model.name);
  const key = `${model.harness}\u0000${normalizedName}`;
  const existing = modelTotals.get(key);
  if (existing) return existing;
  const created: ModelTotalRecord = {
    name: normalizedName,
    harness: model.harness,
    byDay: createZeroNumbers(dayCount),
    inputByDay: createZeroNumbers(dayCount),
    cacheReadByDay: createZeroNumbers(dayCount),
    cacheWriteByDay: createZeroNumbers(dayCount),
    outputByDay: createZeroNumbers(dayCount),
    total: 0,
  };
  modelTotals.set(key, created);
  return created;
}

function accumulateHostModelTokens(input: {
  usage: MobileUsageWidgetSnapshot["usage"];
  day: MobileUsageWidgetDay;
  dayTokens: number;
  dayIdx: number;
  dayCount: number;
  modelTotals: Map<string, ModelTotalRecord>;
  otherByDay: number[];
  otherInputByDay: number[];
  otherCacheReadByDay: number[];
  otherCacheWriteByDay: number[];
  otherOutputByDay: number[];
}): boolean {
  const { usage, day, dayTokens, dayIdx, dayCount, modelTotals, otherByDay } = input;
  const otherTargets = {
    inputByDay: input.otherInputByDay,
    cacheReadByDay: input.otherCacheReadByDay,
    cacheWriteByDay: input.otherCacheWriteByDay,
    outputByDay: input.otherOutputByDay,
  };
  const models = usage.models;
  const expectedLen = (models?.length ?? 0) + 1;
  if (!models || models.length === 0 || day.modelTokens?.length !== expectedLen) {
    if (dayTokens > 0) {
      addAt(otherByDay, dayIdx, dayTokens);
      addDayBreakdownToArrays(day, dayIdx, otherTargets);
    }
    return false;
  }

  const hasPerModelBreakdown = dayHasModelBreakdown(day, expectedLen);
  for (let m = 0; m < models.length; m += 1) {
    const value = day.modelTokens[m] ?? 0;
    if (value <= 0) continue;
    const record = getOrCreateModelRecord(modelTotals, models[m]!, dayCount);
    addAt(record.byDay, dayIdx, value);
    record.total += value;
    if (hasPerModelBreakdown) {
      addModelSlotBreakdownToArrays(day, m, dayIdx, record);
    }
  }
  const otherIdx = models.length;
  addAt(otherByDay, dayIdx, day.modelTokens[otherIdx]);
  if (hasPerModelBreakdown) {
    addModelSlotBreakdownToArrays(day, otherIdx, dayIdx, otherTargets);
  }
  return true;
}

function sumNumbers(values: readonly number[]): number {
  let sum = 0;
  for (const val of values) {
    sum += val;
  }
  return sum;
}

function addHarnessValuesInPlace(target: number[], source: readonly number[]): void {
  for (let i = 0; i < source.length; i += 1) {
    target[i] = (target[i] ?? 0) + (source[i] ?? 0);
  }
}

function mergeSingleDayAcrossHosts(input: {
  dayKey: string;
  dayIdx: number;
  dayCount: number;
  perHostDays: readonly {
    usage: MobileUsageWidgetSnapshot["usage"];
    map: ReadonlyMap<string, MobileUsageWidgetDay>;
  }[];
  modelTotals: Map<string, ModelTotalRecord>;
  otherByDay: number[];
  otherInputByDay: number[];
  otherCacheReadByDay: number[];
  otherCacheWriteByDay: number[];
  otherOutputByDay: number[];
}): { day: MobileUsageWidgetDay; sawModelSeries: boolean; hasCompleteBreakdown: boolean } {
  const {
    dayKey,
    dayIdx,
    dayCount,
    perHostDays,
    modelTotals,
    otherByDay,
    otherInputByDay,
    otherCacheReadByDay,
    otherCacheWriteByDay,
    otherOutputByDay,
  } = input;
  const money: number[] = [];
  const tokens: number[] = [];
  let paid = 0;
  let activeContributors = 0;
  let allActiveContributorsHaveCost = true;
  let tokenContributors = 0;
  let allTokenContributorsHaveBreakdown = true;
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let outputTokens = 0;
  let sawModelSeries = false;

  for (const { usage, map } of perHostDays) {
    const day = map.get(dayKey);
    if (!day) continue;
    addHarnessValuesInPlace(money, day.money);
    addHarnessValuesInPlace(tokens, day.tokens);
    paid += day.paid;

    const dayTokens = sumNumbers(day.tokens);
    const dayMoney = sumNumbers(day.money) + day.paid;
    const hasCost = day.costAvailable ?? dayMoney > 0;
    if (dayTokens > 0 || hasCost) {
      activeContributors += 1;
      allActiveContributorsHaveCost = allActiveContributorsHaveCost && hasCost;
    }
    if (dayTokens > 0) {
      tokenContributors += 1;
      if (dayHasBreakdown(day)) {
        inputTokens += day.inputTokens ?? 0;
        cacheReadTokens += day.cacheReadTokens ?? 0;
        cacheWriteTokens += day.cacheWriteTokens ?? 0;
        outputTokens += day.outputTokens ?? 0;
      } else {
        allTokenContributorsHaveBreakdown = false;
      }
    }

    const hadModels = accumulateHostModelTokens({
      usage,
      day,
      dayTokens,
      dayIdx,
      dayCount,
      modelTotals,
      otherByDay,
      otherInputByDay,
      otherCacheReadByDay,
      otherCacheWriteByDay,
      otherOutputByDay,
    });
    sawModelSeries = sawModelSeries || hadModels;
  }

  const hasExplicitZeroCost =
    sumNumbers(tokens) === 0 &&
    sumNumbers(money) + paid === 0 &&
    perHostDays.some(({ map }) => map.get(dayKey)?.costAvailable === true);
  const costAvailable =
    activeContributors > 0 ? allActiveContributorsHaveCost : hasExplicitZeroCost;
  const hasCompleteBreakdown = tokenContributors > 0 && allTokenContributorsHaveBreakdown;

  return {
    day: {
      money,
      paid,
      tokens,
      costAvailable,
      ...(hasCompleteBreakdown
        ? { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens }
        : {}),
    },
    sawModelSeries,
    hasCompleteBreakdown,
  };
}

function toWidgetUsageDay(day: UsageDailyHistory["daily"][number]): MobileUsageWidgetDay {
  const result: MobileUsageWidgetDay = {
    money: day.money,
    paid: day.paid,
    tokens: day.tokens,
    modelTokens: day.modelTokens,
    // COMPAT(widgetHistoryCost): added in v1.5.6, remove after 2027-05-09.
    // Beta hosts sent placeholder zero costs without availability metadata.
    costAvailable: day.costAvailable ?? day.money.some((cost) => cost > 0),
  };
  if (day.inputTokens !== undefined) result.inputTokens = day.inputTokens;
  if (day.cacheReadTokens !== undefined) result.cacheReadTokens = day.cacheReadTokens;
  if (day.cacheWriteTokens !== undefined) result.cacheWriteTokens = day.cacheWriteTokens;
  if (day.outputTokens !== undefined) result.outputTokens = day.outputTokens;
  if (day.modelInputTokens !== undefined) result.modelInputTokens = day.modelInputTokens;
  if (day.modelCacheReadTokens !== undefined) {
    result.modelCacheReadTokens = day.modelCacheReadTokens;
  }
  if (day.modelCacheWriteTokens !== undefined) {
    result.modelCacheWriteTokens = day.modelCacheWriteTokens;
  }
  if (day.modelOutputTokens !== undefined) result.modelOutputTokens = day.modelOutputTokens;
  return result;
}

function mergeModelSlotValues(
  values: readonly number[] | undefined,
  rawCount: number,
  slotMap: readonly number[],
  mergedCount: number,
): number[] | undefined {
  if (!values || values.length !== rawCount + 1) return values ? [...values] : undefined;
  const merged = createZeroNumbers(mergedCount + 1);
  for (let i = 0; i < rawCount; i += 1) {
    const targetIdx = slotMap[i]!;
    merged[targetIdx] = (merged[targetIdx] ?? 0) + (values[i] ?? 0);
  }
  merged[mergedCount] = values[rawCount] ?? 0;
  return merged;
}

function normalizeWidgetHistoryModels(
  rawModels: readonly MobileUsageWidgetModel[] | undefined,
  daily: MobileUsageWidgetDay[],
): { models?: MobileUsageWidgetModel[]; daily: MobileUsageWidgetDay[] } {
  if (!rawModels || rawModels.length === 0) {
    return { ...(rawModels ? { models: [...rawModels] } : {}), daily };
  }
  const mergedModels: MobileUsageWidgetModel[] = [];
  const indexByKey = new Map<string, number>();
  const slotMap: number[] = [];

  for (const model of rawModels) {
    const normalizedName = stripModelEffortSuffix(model.name);
    const key = `${model.harness}\u0000${normalizedName}`;
    let mergedIdx = indexByKey.get(key);
    if (mergedIdx === undefined) {
      mergedIdx = mergedModels.length;
      indexByKey.set(key, mergedIdx);
      mergedModels.push({ name: normalizedName, harness: model.harness });
    }
    slotMap.push(mergedIdx);
  }

  if (mergedModels.length === rawModels.length) {
    return { models: mergedModels, daily };
  }

  const rawCount = rawModels.length;
  const mergedCount = mergedModels.length;
  const mergedDaily = daily.map((day) => {
    const next: MobileUsageWidgetDay = {
      ...day,
      modelTokens: mergeModelSlotValues(day.modelTokens, rawCount, slotMap, mergedCount),
    };
    if (day.modelInputTokens !== undefined) {
      next.modelInputTokens = mergeModelSlotValues(
        day.modelInputTokens,
        rawCount,
        slotMap,
        mergedCount,
      );
    }
    if (day.modelCacheReadTokens !== undefined) {
      next.modelCacheReadTokens = mergeModelSlotValues(
        day.modelCacheReadTokens,
        rawCount,
        slotMap,
        mergedCount,
      );
    }
    if (day.modelCacheWriteTokens !== undefined) {
      next.modelCacheWriteTokens = mergeModelSlotValues(
        day.modelCacheWriteTokens,
        rawCount,
        slotMap,
        mergedCount,
      );
    }
    if (day.modelOutputTokens !== undefined) {
      next.modelOutputTokens = mergeModelSlotValues(
        day.modelOutputTokens,
        rawCount,
        slotMap,
        mergedCount,
      );
    }
    return next;
  });

  return { models: mergedModels, daily: mergedDaily };
}

export function toWidgetUsageHistory(
  dailyUsage: UsageDailyHistory | undefined,
  scope: "all" | "local" = "local",
): MobileUsageWidgetSnapshot["usage"] {
  const mappedDaily = (dailyUsage?.daily ?? []).map(toWidgetUsageDay);
  const normalized = normalizeWidgetHistoryModels(dailyUsage?.models, mappedDaily);
  return {
    scope,
    days: dailyUsage?.days ?? [],
    daily: normalized.daily,
    models: normalized.models,
  };
}

export function mergeWidgetUsageHistories(
  usages: readonly MobileUsageWidgetSnapshot["usage"][],
  scope: "all" | "local" = "all",
): MobileUsageWidgetSnapshot["usage"] {
  const nonEmpty = usages.filter((usage) => usage.days.length > 0 && usage.daily.length > 0);
  if (nonEmpty.length === 0) {
    return {
      scope,
      days: [],
      daily: [],
    };
  }

  const daySet = new Set<string>();
  const perHostDays = nonEmpty.map((usage) => {
    const map = new Map<string, MobileUsageWidgetDay>();
    const count = Math.min(usage.days.length, usage.daily.length);
    for (let i = 0; i < count; i += 1) {
      const dayKey = usage.days[i];
      const dayVal = usage.daily[i];
      if (dayKey && dayVal) {
        daySet.add(dayKey);
        map.set(dayKey, dayVal);
      }
    }
    return { usage, map };
  });

  const mergedDays = [...daySet].sort().slice(-MERGED_HISTORY_DAYS);
  const modelTotals = new Map<string, ModelTotalRecord>();
  const otherByDay = createZeroNumbers(mergedDays.length);
  const otherInputByDay = createZeroNumbers(mergedDays.length);
  const otherCacheReadByDay = createZeroNumbers(mergedDays.length);
  const otherCacheWriteByDay = createZeroNumbers(mergedDays.length);
  const otherOutputByDay = createZeroNumbers(mergedDays.length);
  const completeBreakdownByDay: boolean[] = [];
  let hasModelSeries = false;

  const mergedDaily: MobileUsageWidgetDay[] = mergedDays.map((dayKey, dayIdx) => {
    const { day, sawModelSeries, hasCompleteBreakdown } = mergeSingleDayAcrossHosts({
      dayKey,
      dayIdx,
      dayCount: mergedDays.length,
      perHostDays,
      modelTotals,
      otherByDay,
      otherInputByDay,
      otherCacheReadByDay,
      otherCacheWriteByDay,
      otherOutputByDay,
    });
    if (sawModelSeries) {
      hasModelSeries = true;
    }
    completeBreakdownByDay.push(hasCompleteBreakdown);
    return day;
  });

  let mergedModels: MobileUsageWidgetModel[] | undefined;
  if (hasModelSeries && modelTotals.size > 0) {
    // All series are kept — every token has a model to attribute to. otherByDay only holds what
    // a host itself reported as unattributed (older daemons, days without model series).
    const ranked = [...modelTotals.values()].sort((a, b) => b.total - a.total);
    mergedModels = ranked.map((model) => ({ name: model.name, harness: model.harness }));
    for (let d = 0; d < mergedDaily.length; d += 1) {
      mergedDaily[d]!.modelTokens = [
        ...ranked.map((model) => model.byDay[d] ?? 0),
        otherByDay[d] ?? 0,
      ];
      if (completeBreakdownByDay[d]) {
        mergedDaily[d]!.modelInputTokens = [
          ...ranked.map((model) => model.inputByDay[d] ?? 0),
          otherInputByDay[d] ?? 0,
        ];
        mergedDaily[d]!.modelCacheReadTokens = [
          ...ranked.map((model) => model.cacheReadByDay[d] ?? 0),
          otherCacheReadByDay[d] ?? 0,
        ];
        mergedDaily[d]!.modelCacheWriteTokens = [
          ...ranked.map((model) => model.cacheWriteByDay[d] ?? 0),
          otherCacheWriteByDay[d] ?? 0,
        ];
        mergedDaily[d]!.modelOutputTokens = [
          ...ranked.map((model) => model.outputByDay[d] ?? 0),
          otherOutputByDay[d] ?? 0,
        ];
      }
    }
  }

  return {
    scope,
    days: mergedDays,
    daily: mergedDaily,
    ...(mergedModels ? { models: mergedModels } : {}),
  };
}

function resolvePreferredComputerId(
  preferredDeviceId: string | null | undefined,
  fallbackAutoDeviceId: string | null | undefined,
): string | null {
  if (preferredDeviceId && preferredDeviceId !== AUTO_USAGE_WIDGET_DEVICE_ID) {
    return preferredDeviceId;
  }
  if (fallbackAutoDeviceId && fallbackAutoDeviceId !== AUTO_USAGE_WIDGET_DEVICE_ID) {
    return fallbackAutoDeviceId;
  }
  return null;
}

export function buildMergedUsageWidgetState(input: {
  states: Readonly<Record<string, UsageWidgetState>>;
  computers: readonly UsageWidgetComputer[];
  preferredDeviceId?: string | null;
}): UsageWidgetState | null {
  const ordered = orderedComputerStateEntries(input);
  if (ordered.length === 0) return null;

  const snapshotEntries = ordered.filter(
    (entry): entry is { id: string; state: Extract<UsageWidgetState, { kind: "snapshot" }> } =>
      entry.state.kind === "snapshot",
  );
  if (snapshotEntries.length === 0) {
    const latestReceivedAtMs = Math.max(...ordered.map((entry) => entry.state.receivedAtMs));
    return {
      kind: "update-desktop",
      receivedAtMs: latestReceivedAtMs,
      deviceName: ordered[0]?.state.deviceName ?? "ClawMuse",
    };
  }

  const primary = snapshotEntries[0]!.state;
  const receivedAtMs = Math.max(...snapshotEntries.map((entry) => entry.state.receivedAtMs));
  const generatedAtMs = Math.max(
    ...snapshotEntries.map((entry) => entry.state.snapshot.generatedAtMs),
  );
  const updatedTimestamps = snapshotEntries
    .map((entry) => entry.state.snapshot.updatedAtMs)
    .filter((ts): ts is number => typeof ts === "number" && Number.isFinite(ts));
  const updatedAtMs = updatedTimestamps.length > 0 ? Math.max(...updatedTimestamps) : generatedAtMs;

  const sources = mergeWidgetSources(snapshotEntries);
  const usage = mergeWidgetUsageHistories(
    snapshotEntries.map((entry) => entry.state.snapshot.usage),
  );

  return {
    kind: "snapshot",
    receivedAtMs,
    deviceName: primary.snapshot.strings.scopeAll ?? primary.deviceName,
    snapshot: {
      version: 1,
      generatedAtMs,
      updatedAtMs,
      locale: primary.snapshot.locale,
      moneySymbol: primary.snapshot.moneySymbol,
      sources,
      usage,
      strings: primary.snapshot.strings,
    },
  };
}

export function selectAutoUsageWidgetDeviceId(input: {
  states: Readonly<Record<string, UsageWidgetState>>;
  preferredDeviceId?: string | null;
}): string | null {
  const { states, preferredDeviceId } = input;
  if (states[AUTO_USAGE_WIDGET_DEVICE_ID]) {
    return AUTO_USAGE_WIDGET_DEVICE_ID;
  }
  const preferred =
    preferredDeviceId && preferredDeviceId !== AUTO_USAGE_WIDGET_DEVICE_ID
      ? preferredDeviceId
      : null;
  if (preferred && states[preferred]?.kind === "snapshot") {
    return preferred;
  }
  let bestId: string | null = null;
  let bestKindRank = -1;
  let bestReceivedAt = -Infinity;
  for (const [deviceId, state] of Object.entries(states)) {
    const rank = state.kind === "snapshot" ? 2 : 1;
    if (rank > bestKindRank || (rank === bestKindRank && state.receivedAtMs > bestReceivedAt)) {
      bestId = deviceId;
      bestKindRank = rank;
      bestReceivedAt = state.receivedAtMs;
    }
  }
  return bestId;
}

export function mergeUsageWidgetState(
  store: UsageWidgetStore,
  input: {
    deviceId: string;
    deviceName: string;
    state: UsageWidgetState;
    preferredDeviceId?: string | null;
    nowMs?: number;
  },
): UsageWidgetStore {
  const nowMs = input.nowMs ?? Date.now();
  const nextStates: Record<string, UsageWidgetState> = {};
  for (const [id, existing] of Object.entries(store.states)) {
    if (
      id !== AUTO_USAGE_WIDGET_DEVICE_ID &&
      nowMs - existing.receivedAtMs <= MAX_USAGE_WIDGET_STATE_AGE_MS
    ) {
      nextStates[id] = existing;
    }
  }
  const previous = nextStates[input.deviceId];
  if (input.state.kind === "update-desktop" && previous?.kind === "snapshot") {
    nextStates[input.deviceId] = previous;
  } else {
    nextStates[input.deviceId] = input.state;
  }

  const computers = store.computers.filter((item) => item.id !== AUTO_USAGE_WIDGET_DEVICE_ID);
  const existingIdx = computers.findIndex((item) => item.id === input.deviceId);
  if (existingIdx >= 0) {
    computers[existingIdx] = { id: input.deviceId, name: input.deviceName };
  } else if (input.deviceId !== AUTO_USAGE_WIDGET_DEVICE_ID) {
    computers.push({ id: input.deviceId, name: input.deviceName });
  }

  const preferredDeviceId = resolvePreferredComputerId(input.preferredDeviceId, store.autoDeviceId);
  const mergedAutoState = buildMergedUsageWidgetState({
    states: nextStates,
    computers,
    preferredDeviceId,
  });
  if (mergedAutoState) {
    nextStates[AUTO_USAGE_WIDGET_DEVICE_ID] = mergedAutoState;
  }

  return {
    version: 2,
    computers,
    states: nextStates,
    autoDeviceId: selectAutoUsageWidgetDeviceId({
      states: nextStates,
      preferredDeviceId,
    }),
  };
}

export function reconcileUsageWidgetComputers(
  store: UsageWidgetStore,
  input: {
    computers: readonly UsageWidgetComputer[];
    preferredDeviceId?: string | null;
  },
): UsageWidgetStore {
  const computers = input.computers.filter((item) => item.id !== AUTO_USAGE_WIDGET_DEVICE_ID);
  const allowed = new Set(computers.map((item) => item.id));
  const nextStates: Record<string, UsageWidgetState> = {};
  for (const [id, state] of Object.entries(store.states)) {
    if (id !== AUTO_USAGE_WIDGET_DEVICE_ID && allowed.has(id)) {
      nextStates[id] = state;
    }
  }
  const preferredDeviceId = resolvePreferredComputerId(input.preferredDeviceId, store.autoDeviceId);
  const mergedAutoState = buildMergedUsageWidgetState({
    states: nextStates,
    computers,
    preferredDeviceId,
  });
  if (mergedAutoState) {
    nextStates[AUTO_USAGE_WIDGET_DEVICE_ID] = mergedAutoState;
  }
  return {
    version: 2,
    computers,
    states: nextStates,
    autoDeviceId: selectAutoUsageWidgetDeviceId({
      states: nextStates,
      preferredDeviceId,
    }),
  };
}

export function mapSourceLogo(providerId: string): MobileUsageWidgetSource["logo"] {
  const normalized = providerId.toLowerCase();
  if (normalized.includes("claude")) return "claude";
  if (normalized.includes("codex") || normalized.includes("openai")) return "codex";
  if (normalized.includes("antigravity")) return "antigravity";
  if (normalized.includes("grok") || normalized.includes("xai")) return "grok";
  if (normalized.includes("kimi") || normalized.includes("moonshot")) return "kimi";
  if (
    normalized.includes("cindy") ||
    normalized.includes("clawmuse") ||
    normalized.includes("muse")
  ) {
    return "cindy";
  }
  return null;
}

function levelFromRemainingPercent(remainingPercent: number): UsageWidgetLevel {
  if (remainingPercent <= 10) return "error";
  if (remainingPercent <= 30) return "warn";
  return "normal";
}

function parseResetsAtMs(resetsAt: string | number | null | undefined): number | null {
  if (typeof resetsAt === "number" && Number.isFinite(resetsAt)) {
    return resetsAt > 1e11 ? resetsAt : resetsAt * 1000;
  }
  if (typeof resetsAt === "string" && resetsAt.length > 0) {
    const parsed = Date.parse(resetsAt);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function windowDurationMinutes(window: UsageWindow): number {
  if (window.durationSeconds && window.durationSeconds > 0) return window.durationSeconds / 60;
  const period = widgetWindowPeriod(window);
  if (period === "session") return 300;
  if (period === "weekly") return 7 * 24 * 60;
  const id = `${window.id} ${window.label}`.toLowerCase();
  if (
    id.includes("5h") ||
    id.includes("5-hour") ||
    id.includes("session") ||
    id.includes("5 小时")
  ) {
    return 300;
  }
  if (id.includes("7d") || id.includes("week") || id.includes("7 天") || id.includes("周")) {
    return 7 * 24 * 60;
  }
  if (id.includes("month") || id.includes("30d") || id.includes("月")) {
    return 30 * 24 * 60;
  }
  if (id.includes("day") || id.includes("24h") || id.includes("日") || id.includes("天")) {
    return 24 * 60;
  }
  return 0;
}

function computeTimeFraction(
  windowMinutes: number,
  resetsAtMs: number | null,
  nowMs: number,
): number | null {
  if (resetsAtMs === null || windowMinutes <= 0) return null;
  const totalMs = windowMinutes * 60_000;
  const remainingMs = Math.max(0, Math.min(totalMs, resetsAtMs - nowMs));
  return Math.max(0, Math.min(1, 1 - remainingMs / totalMs));
}

function willLeaveQuotaUnused(
  remainingPercent: number,
  windowMinutes: number,
  resetsAtMs: number | null,
  nowMs: number,
): boolean {
  if (resetsAtMs === null || windowMinutes < 24 * 60) return false;
  const remainingHours = (resetsAtMs - nowMs) / 3_600_000;
  if (remainingHours <= 0 || remainingHours > 72) return false;
  const timeFraction = computeTimeFraction(windowMinutes, resetsAtMs, nowMs);
  if (timeFraction === null || timeFraction < 0.5) return false;
  const usedFraction = Math.max(0, Math.min(1, (100 - remainingPercent) / 100));
  const projectedUsedAtReset = timeFraction > 0 ? usedFraction / timeFraction : 0;
  return projectedUsedAtReset < 0.75 && remainingPercent >= 25;
}

function ringColorForSource(
  logo: MobileUsageWidgetSource["logo"],
  index: number,
  level: UsageWidgetLevel,
): string {
  if (level === "error") return "error";
  if (level === "warn") return "warn";
  if (logo === "claude") {
    if (index === 0) return "claude";
    if (index === 1) return "claude2";
    return "claude3";
  }
  if (logo === "codex") return "codex";
  return "pi";
}

function computeLegendSubLevel(unusedAtReset: boolean, leftHours: number): UsageWidgetLevel {
  if (!unusedAtReset || leftHours <= 0) return "normal";
  if (leftHours <= 6) return "error";
  if (leftHours <= 24) return "warn";
  return "normal";
}

export function formatShortResetDuration(
  resetsAtMs: number | null,
  nowMs: number,
  strings: Record<string, string>,
): string {
  if (resetsAtMs === null) return "";
  const diffMs = resetsAtMs - nowMs;
  if (diffMs <= 0) return "";
  const totalMinutes = Math.max(1, Math.floor(diffMs / 60_000));
  const d = Math.floor(totalMinutes / 1440);
  const h = Math.floor((totalMinutes % 1440) / 60);
  const m = totalMinutes % 60;
  const render = (key: string, vars: Record<string, string>) => {
    let template = strings[key] ?? "";
    for (const [k, v] of Object.entries(vars)) {
      template = template.replace(`{{${k}}}`, v);
    }
    return template;
  };
  if (d > 0) {
    return h > 0
      ? render("durationShort.daysHours", { d: String(d), h: String(h) })
      : render("durationShort.days", { d: String(d) });
  }
  if (h > 0) {
    return m > 0
      ? render("durationShort.hoursMinutes", { h: String(h), m: String(m) })
      : render("durationShort.hours", { h: String(h) });
  }
  return render("durationShort.minutes", { m: String(m) });
}

function shortenWidgetWindowLabel(label: string): string {
  return label
    .trim()
    .replace(/\bclaude\s*(?:and|&)\s*gpt\b/gi, "Claude/GPT")
    .replace(/\s+/g, " ");
}

function normalizeAntigravityGroupLabel(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/(?:^|\s+)models$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (/^claude\s*(?:and|&|\/)\s*gpt$/i.test(cleaned)) return "Claude/GPT";
  return cleaned;
}

function extractAntigravityWindowGroup(window: UsageWindow): string | null {
  const dotIndex = window.label.indexOf(" · ");
  if (dotIndex > 0) {
    return normalizeAntigravityGroupLabel(window.label.slice(0, dotIndex));
  }
  const shortMatch = /^(.+?)\s+(?:5h|wk|mo|7d|30d|weekly|monthly)$/i.exec(
    (window.shortLabel ?? "").trim(),
  );
  if (shortMatch?.[1]) {
    return normalizeAntigravityGroupLabel(shortMatch[1]);
  }
  const id = window.id.toLowerCase();
  if (id.startsWith("gemini-") || id.startsWith("gemini_")) return "Gemini";
  if (id.startsWith("3p-") || id.startsWith("3p_")) return "Claude/GPT";
  return null;
}

function antigravityGroupSlug(label: string): string {
  return (
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "group"
  );
}

function widgetWindowPeriod(
  window: UsageWindow,
  stripGroup = false,
): MobileUsageWidgetWindow["period"] {
  const id = window.id.toLowerCase().replaceAll("-", "_");
  const tag = (window.shortLabel || window.label).trim().toLowerCase();
  if (id === "five_hour" || id === "session" || tag === "5h") return "session";
  if (id === "weekly" || tag === "wk" || tag === "7d") return "weekly";
  if (stripGroup) {
    if (
      window.durationSeconds === 18_000 ||
      /(?:^|[-_ ·])(?:5h|five[_ -]?hour|session)\b/i.test(
        `${window.id} ${window.shortLabel ?? ""} ${window.label}`,
      )
    ) {
      return "session";
    }
    if (
      window.durationSeconds === 604_800 ||
      /(?:^|[-_ ·])(?:wk|7d|weekly)\b/i.test(
        `${window.id} ${window.shortLabel ?? ""} ${window.label}`,
      )
    ) {
      return "weekly";
    }
  }
  return undefined;
}

function shortWindowTag(window: UsageWindow, stripGroup = false): string {
  if (stripGroup) {
    const period = widgetWindowPeriod(window, true);
    if (period === "session") return "5h";
    if (period === "weekly") return "wk";
  }
  if (window.shortLabel) return shortenWidgetWindowLabel(window.shortLabel);
  const id = `${window.id} ${window.label}`.toLowerCase();
  if (
    id.includes("5h") ||
    id.includes("5-hour") ||
    id.includes("session") ||
    id.includes("5 小时")
  ) {
    return "5h";
  }
  if (id.includes("7d") || id.includes("week") || id.includes("7 天") || id.includes("周")) {
    return "7d";
  }
  if (id.includes("month") || id.includes("30d") || id.includes("月")) {
    return "30d";
  }
  return shortenWidgetWindowLabel(window.label).slice(0, 6);
}

function windowPeriodSortRank(period: MobileUsageWidgetWindow["period"]): number {
  if (period === "session") return 0;
  if (period === "weekly") return 1;
  return 2;
}

function resolveQuotaReading(
  entry: UsageReportEntry,
  nowMs: number,
): {
  report: AvailableUsageReport;
  fetchedAt: string;
  stale: boolean;
  retainedFromFailure: boolean;
} | null {
  if (entry.report.status === "available") {
    const fetchedAt = entry.successfulAt ?? entry.fetchedAt;
    const fetchedMs = Date.parse(fetchedAt);
    const manualStale =
      entry.refresh === "manual" &&
      (!Number.isFinite(fetchedMs) || nowMs - fetchedMs >= MANUAL_READING_TTL_MS);
    return {
      report: entry.report,
      fetchedAt,
      stale: manualStale,
      retainedFromFailure: false,
    };
  }
  // The final report can describe just one login. Another login may have timed out.
  const hasFetchError = Boolean(
    entry.report.status === "error" ||
    entry.loginErrors?.some(({ report }) => report.status === "error"),
  );
  if (
    (hasFetchError || entry.savedOnly || entry.report.status === "not_fetched") &&
    entry.lastSuccessful
  ) {
    return {
      ...entry.lastSuccessful,
      stale: true,
      retainedFromFailure: hasFetchError && !entry.savedOnly,
    };
  }
  return null;
}

function resolveWindowRemainingPct(window: UsageWindow): number {
  const raw =
    window.remainingPct ??
    (window.usedPct !== undefined && window.usedPct !== null ? 100 - window.usedPct : 100);
  return Math.max(0, Math.min(100, raw));
}

function buildSubscriptionSourceFromReport(
  entry: Pick<UsageReportEntry, "id" | "sourceId" | "sourceLabel" | "account">,
  content: AvailableUsageReport,
  stale: boolean,
  activeProviders: ReadonlySet<string>,
  nowMs: number,
  strings: Record<string, string>,
  options?: {
    idOverride?: string;
    subOverride?: string | null;
    stripGroup?: boolean;
    fetchedAtMs?: number | null;
  },
): MobileUsageWidgetSource | null {
  const { windows } = content;
  if (windows.length === 0) return null;

  const stripGroup = options?.stripGroup ?? false;
  const logo = mapSourceLogo(entry.sourceId);
  const displayName = entry.account.label?.trim() || entry.sourceLabel || entry.sourceId;
  const monogram = (displayName[0] ?? entry.sourceId[0] ?? "?").toUpperCase();
  const subLabel =
    options?.subOverride !== undefined ? options.subOverride : (content.planLabel ?? null);

  const evaluated = windows
    .map((window) => {
      const remainingPct = resolveWindowRemainingPct(window);
      const resetsAtMs = parseResetsAtMs(window.resetsAt);
      const durationMin = windowDurationMinutes(window);
      const period = widgetWindowPeriod(window, stripGroup);
      return {
        window,
        period,
        remainingPct,
        resetsAtMs,
        durationMin,
        timeFraction: computeTimeFraction(durationMin, resetsAtMs, nowMs),
        unusedAtReset: willLeaveQuotaUnused(remainingPct, durationMin, resetsAtMs, nowMs),
      };
    })
    .sort((left, right) => windowPeriodSortRank(left.period) - windowPeriodSortRank(right.period));

  // Choose the tightest window (lowest remaining percentage) for the primary tube reading.
  const tightest = evaluated.reduce((best, current) =>
    current.remainingPct < best.remainingPct ? current : best,
  );

  const remaining = Math.round(tightest.remainingPct);
  const fill = Math.max(0, Math.min(1, remaining / 100));
  const level = levelFromRemainingPercent(remaining);
  const emphasized = activeProviders.has(entry.sourceId.toLowerCase());
  const when = formatShortResetDuration(tightest.resetsAtMs, nowMs, strings);
  const anyUnusedAtReset = evaluated.some((item) => item.unusedAtReset);

  const rings = evaluated.slice(0, 3).map((item, idx) => {
    const wLevel = levelFromRemainingPercent(item.remainingPct);
    return {
      fraction: Math.max(0, Math.min(1, item.remainingPct / 100)),
      color: ringColorForSource(logo, idx, wLevel),
      track: null,
      timeFraction: item.timeFraction,
    };
  });

  const legend = evaluated.slice(0, 3).map((item, idx) => {
    const wLevel = levelFromRemainingPercent(item.remainingPct);
    const sub = formatShortResetDuration(item.resetsAtMs, nowMs, strings);
    const leftHours =
      item.resetsAtMs !== null ? (item.resetsAtMs - nowMs) / 3_600_000 : Number.POSITIVE_INFINITY;
    return {
      window: shortWindowTag(item.window, stripGroup),
      value: String(Math.round(item.remainingPct)),
      unit: "%",
      sub: sub || null,
      subLevel: computeLegendSubLevel(item.unusedAtReset, leftHours),
      color: ringColorForSource(logo, idx, wLevel),
    };
  });

  const detail: MobileUsageWidgetDetail = {
    title: displayName,
    plan: subLabel ?? "",
    rings,
    bigValue: String(remaining),
    bigUnit: "%",
    bigCaption: when,
    bigCompact: false,
    bigColor: ringColorForSource(logo, 0, level),
    legend: legend.map((item) => ({
      label: `${item.window} ${item.value}%${item.sub ? ` · ${item.sub}` : ""}`,
      color: item.color,
    })),
  };

  const widgetWindows = evaluated.map(
    (item, index): MobileUsageWidgetWindow => ({
      id: item.window.id,
      period: item.period,
      label: shortWindowTag(item.window, stripGroup) || shortenWidgetWindowLabel(item.window.label),
      remainingPercent: Math.round(item.remainingPct),
      timeFraction: item.resetsAtMs != null && item.resetsAtMs > nowMs ? item.timeFraction : null,
      color: ringColorForSource(logo, index, levelFromRemainingPercent(item.remainingPct)),
      resetsAtMs: item.resetsAtMs,
      unusedAtReset: item.unusedAtReset,
    }),
  );

  return {
    id: options?.idOverride ?? entry.id,
    kind: "subscription",
    name: displayName,
    providerLabel: entry.sourceLabel || entry.sourceId,
    logo,
    monogram,
    value: String(remaining),
    unit: "%",
    label: null,
    sub: subLabel,
    level,
    fill,
    reserve: false,
    emphasized,
    stale,
    ...(options?.fetchedAtMs != null ? { fetchedAtMs: options.fetchedAtMs } : {}),
    when,
    resetsAtMs: tightest.resetsAtMs,
    unusedAtReset: anyUnusedAtReset,
    detail,
    windows: widgetWindows.slice(0, 3),
  };
}

function buildSubscriptionSourcesFromReport(
  entry: Pick<UsageReportEntry, "id" | "sourceId" | "sourceLabel" | "account">,
  content: AvailableUsageReport,
  stale: boolean,
  activeProviders: ReadonlySet<string>,
  nowMs: number,
  strings: Record<string, string>,
  fetchedAtMs?: number | null,
): MobileUsageWidgetSource[] {
  if (entry.sourceId.toLowerCase() === "antigravity") {
    const activeWindows = content.windows.filter(
      (window) => window.remainingPct != null || window.usedPct != null,
    );
    if (activeWindows.length === 0) return [];
    const grouped = new Map<string, UsageWindow[]>();
    for (const window of activeWindows) {
      const group = extractAntigravityWindowGroup(window) ?? "";
      const bucket = grouped.get(group);
      if (bucket) {
        bucket.push(window);
      } else {
        grouped.set(group, [window]);
      }
    }
    const namedGroups = [...grouped.entries()].filter(([group]) => group.length > 0);
    // Keep the pool identity even when a host only has a single live limit left.
    if (namedGroups.length > 0 && namedGroups.length === grouped.size) {
      const rows: MobileUsageWidgetSource[] = [];
      for (const [groupLabel, groupWindows] of namedGroups) {
        const sub = content.planLabel ? `${groupLabel} · ${content.planLabel}` : groupLabel;
        const built = buildSubscriptionSourceFromReport(
          entry,
          { ...content, windows: groupWindows },
          stale,
          activeProviders,
          nowMs,
          strings,
          {
            idOverride: `${entry.id}:group:${antigravityGroupSlug(groupLabel)}`,
            subOverride: sub,
            stripGroup: true,
            fetchedAtMs,
          },
        );
        if (built) rows.push(built);
      }
      return rows;
    }
    const built = buildSubscriptionSourceFromReport(
      entry,
      { ...content, windows: activeWindows },
      stale,
      activeProviders,
      nowMs,
      strings,
      { stripGroup: true, fetchedAtMs },
    );
    return built ? [built] : [];
  }

  const built = buildSubscriptionSourceFromReport(
    entry,
    content,
    stale,
    activeProviders,
    nowMs,
    strings,
    { fetchedAtMs },
  );
  return built ? [built] : [];
}

function resolveBalanceTotal(balance: UsageBalance): number | null {
  if (balance.limit != null) return balance.limit;
  if (balance.remaining != null && balance.used != null) {
    return balance.remaining + balance.used;
  }
  return null;
}

function resolveBalanceFillAndLevel(
  remaining: number | null | undefined,
  total: number | null,
): { fill: number; level: UsageWidgetLevel } {
  if (remaining == null) {
    return { fill: 0.65, level: "normal" };
  }
  if (remaining <= 0) {
    return { fill: 0, level: "error" };
  }
  if (!total || total <= 0) {
    return { fill: 0.65, level: "normal" };
  }
  const ratio = Math.max(0, Math.min(1, remaining / total));
  return {
    fill: ratio,
    level: ratio <= 0.2 ? "warn" : "normal",
  };
}

function formatBalanceAmount(rawAmount: number): string {
  if (rawAmount >= 100) return String(Math.round(rawAmount));
  return rawAmount.toFixed(rawAmount >= 10 ? 1 : 2);
}

function buildBalanceSource(
  entry: UsageReportEntry,
  balance: UsageBalance,
  planLabel: string | undefined,
  stale: boolean,
  activeProviders: ReadonlySet<string>,
  fetchedAtMs?: number | null,
): MobileUsageWidgetSource | null {
  const rawAmount = balance.remaining ?? balance.used;
  if (rawAmount === undefined || rawAmount === null || !Number.isFinite(rawAmount)) return null;

  const logo = mapSourceLogo(entry.sourceId);
  const displayName =
    balance.label?.trim() || entry.account.label?.trim() || entry.sourceLabel || entry.sourceId;
  const monogram = (displayName[0] ?? entry.sourceId[0] ?? "?").toUpperCase();
  const total = resolveBalanceTotal(balance);
  const { fill, level } = resolveBalanceFillAndLevel(balance.remaining, total);
  const unit = balance.unit === "usd" ? "$" : balance.unit;

  return {
    id: `${entry.id}:balance:${balance.id}`,
    kind: "balance",
    name: displayName,
    providerLabel: entry.sourceLabel || entry.sourceId,
    logo,
    monogram,
    value: formatBalanceAmount(rawAmount),
    unit,
    label: null,
    sub: planLabel ?? null,
    level,
    fill,
    reserve: false,
    emphasized: activeProviders.has(entry.sourceId.toLowerCase()),
    stale,
    ...(fetchedAtMs != null ? { fetchedAtMs } : {}),
    when: "",
    resetsAtMs: parseResetsAtMs(balance.resetsAt),
  };
}

function toSyntheticUsageWindow(
  id: "session" | "weekly",
  label: "5h" | "7d",
  window: ClawMuseStatusUsageWindow | null | undefined,
): UsageWindow | null {
  if (!window || window.unlimited) return null;
  return {
    id,
    label,
    usedPct: window.usedPercent,
    remainingPct: Math.max(0, 100 - window.usedPercent),
    resetsAt: window.resetsAt ? new Date(window.resetsAt).toISOString() : undefined,
  };
}

function buildSourcesFromServiceUsages(
  serviceUsages: readonly ClawMuseStatusUsage[],
  activeProviders: ReadonlySet<string>,
  nowMs: number,
  strings: Record<string, string>,
): MobileUsageWidgetSource[] {
  const sources: MobileUsageWidgetSource[] = [];
  for (const usage of serviceUsages) {
    const windows = [
      toSyntheticUsageWindow("session", "5h", usage.session),
      toSyntheticUsageWindow("weekly", "7d", usage.weekly),
    ].filter((window) => window !== null);
    const label = usage.label ?? usage.provider;
    const built = buildSubscriptionSourceFromReport(
      {
        id: `service:${usage.provider}:${label}`,
        sourceId: usage.provider,
        sourceLabel: label,
        account: { label },
      },
      { status: "available", windows },
      false,
      activeProviders,
      nowMs,
      strings,
    );
    if (built) sources.push(built);
  }

  return sources;
}

export type AgentUsageSample = Pick<
  Agent,
  "id" | "provider" | "model" | "lastUsage" | "lastActivityAt" | "updatedAt"
> & { turnOpen?: boolean };

export function buildWidgetLocalizedStrings(locale: string): Record<string, string> {
  const isZh = locale.toLowerCase().startsWith("zh");
  if (isZh) {
    return {
      today: "今天",
      yesterday: "昨天",
      lastSevenDays: "近 7 天",
      dailyAverage: "日均",
      paid: "实付",
      reportedCost: "已上报费用",
      noCostData: "暂无费用数据",
      noHistoryTitle: "暂无历史用量",
      noHistoryBody: "打开 ClawMuse 连接电脑同步用量；若仍无数据，请更新电脑端。",
      tokenUnit: "总 token",
      monthScopeAll: "近 30 天 · 全部设备",
      monthScopeLocal: "近 30 天 · 这台电脑",
      scopeAll: "全部设备",
      scopeLocal: "这台电脑",
      "harness.claude-code": "Claude Code",
      "harness.codex": "Codex",
      "harness.pi": "Pi",
      "harness.antigravity": "Antigravity",
      updatedJustNow: "刚刚更新",
      updatedMinutes: "{{n}} 分钟前更新",
      updatedHours: "{{n}} 小时前更新",
      updatedDays: "{{n}} 天前更新",
      "durationShort.daysHours": "{{d}}天{{h}}时",
      "durationShort.days": "{{d}}天",
      "durationShort.hoursMinutes": "{{h}}时{{m}}分",
      "durationShort.hours": "{{h}}时",
      "durationShort.minutes": "{{m}}分",
    };
  }
  return {
    today: "Today",
    yesterday: "Yesterday",
    lastSevenDays: "Last 7 days",
    dailyAverage: "Daily avg",
    paid: "Paid",
    reportedCost: "Reported cost",
    noCostData: "Cost unavailable",
    noHistoryTitle: "History unavailable",
    noHistoryBody:
      "Open ClawMuse and connect to sync usage. Update the host if history is unavailable.",
    tokenUnit: "total tokens",
    monthScopeAll: "Last 30 days · All devices",
    monthScopeLocal: "Last 30 days · This computer",
    scopeAll: "All devices",
    scopeLocal: "This computer",
    "harness.claude-code": "Claude Code",
    "harness.codex": "Codex",
    "harness.pi": "Pi",
    "harness.antigravity": "Antigravity",
    updatedJustNow: "Updated just now",
    updatedMinutes: "Updated {{n}}m ago",
    updatedHours: "Updated {{n}}h ago",
    updatedDays: "Updated {{n}}d ago",
    "durationShort.daysHours": "{{d}}d {{h}}h",
    "durationShort.days": "{{d}}d",
    "durationShort.hoursMinutes": "{{h}}h {{m}}m",
    "durationShort.hours": "{{h}}h",
    "durationShort.minutes": "{{m}}m",
  };
}

export interface BuildHostUsageWidgetSnapshotInput {
  reports?: readonly UsageReportEntry[];
  previousSnapshot?: MobileUsageWidgetSnapshot;
  serviceUsages?: readonly ClawMuseStatusUsage[];
  agents: readonly AgentUsageSample[];
  dailyUsage?: UsageDailyHistory;
  deviceName?: string;
  locale: string;
  nowMs?: number;
}

function collectSourcesFromReports(
  reports: readonly UsageReportEntry[],
  previousSourceIds: ReadonlySet<string> | undefined,
  activeProviders: ReadonlySet<string>,
  nowMs: number,
  strings: Record<string, string>,
): { sources: MobileUsageWidgetSource[]; updatedAtMs: number | null } {
  const sources: MobileUsageWidgetSource[] = [];
  let updatedAtMs: number | null = null;
  for (const entry of reports) {
    const reading = resolveQuotaReading(entry, nowMs);
    if (!reading) continue;
    const { report, stale, fetchedAt, retainedFromFailure } = reading;
    const parsedTimestamp = Date.parse(fetchedAt);
    const fetchedAtMs = Number.isFinite(parsedTimestamp) ? parsedTimestamp : null;
    const countBefore = sources.length;
    const subscriptions = buildSubscriptionSourcesFromReport(
      entry,
      report,
      stale,
      activeProviders,
      nowMs,
      strings,
      fetchedAtMs,
    );
    // A transient failure can retain a visible reading, but must not restore one already removed.
    for (const subscription of subscriptions) {
      if (!retainedFromFailure || !previousSourceIds || previousSourceIds.has(subscription.id)) {
        sources.push(subscription);
      }
    }
    for (const balance of report.balances ?? []) {
      const builtBalance = buildBalanceSource(
        entry,
        balance,
        report.planLabel,
        stale,
        activeProviders,
        fetchedAtMs,
      );
      if (
        builtBalance &&
        (!retainedFromFailure || !previousSourceIds || previousSourceIds.has(builtBalance.id))
      ) {
        sources.push(builtBalance);
      }
    }
    if (sources.length > countBefore && fetchedAtMs !== null) {
      if (updatedAtMs === null || fetchedAtMs > updatedAtMs) {
        updatedAtMs = fetchedAtMs;
      }
    }
  }
  return { sources, updatedAtMs };
}

function widgetSourceResetOrder(source: MobileUsageWidgetSource, nowMs: number): [number, number] {
  let weekly = Number.POSITIVE_INFINITY;
  let other = Number.POSITIVE_INFINITY;
  for (const window of source.windows ?? []) {
    const resetsAt = window.resetsAtMs;
    if (resetsAt == null || !Number.isFinite(resetsAt) || resetsAt <= nowMs) continue;
    const isWeekly =
      window.period === "weekly" ||
      /(^|[:_-])weekly($|[:_-])/i.test(window.id ?? "") ||
      /\b(?:wk|7d|weekly)\b/i.test(window.label);
    if (isWeekly) {
      weekly = Math.min(weekly, resetsAt);
    } else {
      other = Math.min(other, resetsAt);
    }
  }
  if (weekly !== Number.POSITIVE_INFINITY) return [0, weekly];
  if (other !== Number.POSITIVE_INFINITY) return [1, other];
  return [2, 0];
}

/**
 * Sorts overview rows by soonest upcoming weekly reset, followed by other upcoming resets,
 * then balances or accounts without a future reset time. Ties keep their existing order.
 */
export function sortWidgetSourcesByReset(
  sources: readonly MobileUsageWidgetSource[],
  nowMs: number,
): MobileUsageWidgetSource[] {
  return sources
    .map((source) => {
      const [group, resetsAt] = widgetSourceResetOrder(source, nowMs);
      return { source, group, resetsAt };
    })
    .sort((a, b) => a.group - b.group || a.resetsAt - b.resetsAt)
    .map(({ source }) => source);
}

export function buildHostUsageWidgetSnapshot(input: BuildHostUsageWidgetSnapshotInput): {
  snapshot: MobileUsageWidgetSnapshot;
} {
  const nowMs = input.nowMs ?? Date.now();
  const strings = buildWidgetLocalizedStrings(input.locale);

  const activeProviders = new Set<string>();
  for (const agent of input.agents) {
    if (agent.turnOpen) {
      activeProviders.add(agent.provider.toLowerCase());
    }
  }

  const { sources, updatedAtMs } = collectSourcesFromReports(
    input.reports ?? [],
    input.previousSnapshot && new Set(input.previousSnapshot.sources.map(({ id }) => id)),
    activeProviders,
    nowMs,
    strings,
  );
  if (input.reports === undefined && input.serviceUsages) {
    sources.push(
      ...buildSourcesFromServiceUsages(input.serviceUsages, activeProviders, nowMs, strings),
    );
  }

  const trimmedDeviceName = input.deviceName?.trim();
  const annotatedSources = trimmedDeviceName
    ? sources.map((source) => ({
        ...source,
        hostNames: mergeHostNames(source.hostNames, [trimmedDeviceName]),
      }))
    : sources;

  const usage = toWidgetUsageHistory(input.dailyUsage, "local");

  return {
    snapshot: {
      version: 1,
      generatedAtMs: nowMs,
      updatedAtMs: updatedAtMs ?? (annotatedSources.length > 0 ? nowMs : null),
      locale: input.locale,
      moneySymbol: "$",
      sources: annotatedSources,
      usage,
      strings,
    },
  };
}
