import type { UsageReportEntry } from "@getpaseo/protocol/messages";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { installUsageReportsFixture } from "../support/helpers/usage-reports";
import { openUsageFromItem, showUsageAs } from "../support/helpers/usage-sidebar-item";

const ICON = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="currentColor"/></svg>';

function report(input: {
  sourceId: string;
  sourceLabel: string;
  report:
    | Partial<Extract<UsageReportEntry["report"], { status: "available" }>>
    | Exclude<UsageReportEntry["report"], { status: "available" }>;
}): UsageReportEntry {
  return {
    id: `${input.sourceId}:account`,
    account: { label: input.sourceId === "alpha" ? "dev@example.com" : undefined },
    fetchedAt: "2026-01-01T00:00:00.000Z",
    sourceId: input.sourceId,
    sourceLabel: input.sourceLabel,
    icon: ICON,
    report:
      input.report.status === "error" ||
      input.report.status === "unavailable" ||
      input.report.status === "not_fetched"
        ? input.report
        : {
            status: "available",
            windows: [],
            ...input.report,
          },
  };
}

test("shows Copilot account quotas and distinguishes excluded premium requests", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await installUsageReportsFixture(page, {
    lists: [
      [
        report({
          sourceId: "copilot",
          sourceLabel: "GitHub Copilot",
          report: {
            planLabel: "individual",
            balances: [
              {
                id: "copilot_chat",
                label: "Chat requests",
                used: 0,
                remaining: 200,
                limit: 200,
                unit: "requests",
              },
              {
                id: "copilot_completions",
                label: "Code completions",
                used: 0,
                remaining: 2000,
                limit: 2000,
                unit: "requests",
              },
            ],
            details: [
              { id: "copilot_source", label: "Account source", value: "GitHub CLI" },
              {
                id: "copilot_premium_interactions",
                label: "Premium requests",
                value: "Not included",
              },
              { id: "reset", label: "Quota reset", value: "2026-11-01" },
            ],
          },
        }),
      ],
    ],
  });
  await gotoAppShell(page);
  await openUsageFromItem(page);
  const card = page.getByTestId("usage-report-copilot:account");
  await expect(card.getByText("GitHub Copilot account", { exact: true })).toBeVisible();
  await expect(card.getByText("Individual account", { exact: true })).toBeVisible();
  await expect(card.getByText("GitHub CLI account", { exact: true })).toBeVisible();
  await expect(card.getByText("Not included", { exact: true })).toBeVisible();
  await expect(
    card.getByTestId("provider-usage-balance-copilot_premium_interactions-value"),
  ).toHaveCount(0);
  await showUsageAs(page, "remaining");
  await expect(card.getByTestId("provider-usage-balance-copilot_chat-value")).toContainText(
    "200 / 200 left",
  );
  await expect(card.getByTestId("provider-usage-balance-copilot_completions-value")).toContainText(
    "2,000 / 2,000 left",
  );
});
