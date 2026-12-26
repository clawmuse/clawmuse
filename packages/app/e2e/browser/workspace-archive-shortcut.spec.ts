import { existsSync } from "node:fs";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";
import { seedMockAgentWorkspace } from "../support/helpers/mock-agent";

test("AI archive preserves unverified agents through the real daemon", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  const workspace = await seedMockAgentWorkspace({
    repoPrefix: "ai-archive-",
    title: "Unverified task",
  });
  try {
    await gotoAppShell(page);
    await waitForSidebarHydration(page);
    await page.locator('[data-testid="sidebar-ai-archive"]:visible').first().click();
    await page.getByTestId("ai-archive-auto").click();
    const row = page.getByTestId(`ai-archive-row-${workspace.agentId}`);
    await expect(row).toContainText("Keep open");
    await expect(row).toContainText("Not enough conversation history to verify completion.");
    await expect(page.getByTestId("ai-archive-scan")).toBeEnabled();
    expect(
      (await workspace.client.fetchAgent({ agentId: workspace.agentId }))?.agent.archivedAt,
    ).toBeNull();
    expect(existsSync(workspace.cwd)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("ai-archive-1280.png") });
  } finally {
    await workspace.cleanup();
  }
});
