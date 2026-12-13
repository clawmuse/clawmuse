import { useMemo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { HistoryRange } from "./history-model";

const ranges = [1, "yesterday", 7, 14, 30] as const;

export function HistoryRangeControl({
  value,
  onChange,
  testID,
}: {
  value: HistoryRange;
  onChange: (days: HistoryRange) => void;
  testID: string;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const today = zh ? "今天" : "Today";
  const yesterday = zh ? "昨天" : "Yesterday";
  const unit = zh ? "天" : "d";
  const options = useMemo(() => {
    const labels = { 1: today, yesterday, 7: `7${unit}`, 14: `14${unit}`, 30: `30${unit}` };
    return ranges.map((days) => ({
      value: String(days),
      label: labels[days],
      testID: `${testID}-${days}`,
    }));
  }, [testID, today, yesterday, unit]);
  const select = useCallback(
    (key: string) => {
      const day = ranges.find((candidate) => String(candidate) === key);
      if (day) onChange(day);
    },
    [onChange],
  );
  return (
    <SegmentedControl
      size="sm"
      options={options}
      value={String(value)}
      onValueChange={select}
      testID={testID}
    />
  );
}
