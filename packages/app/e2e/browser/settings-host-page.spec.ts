import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { getServerId } from "../support/helpers/server-id";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import {
  addOfflineHostAndReload,
  openHostAppearanceSettings,
  reloadPreservingHostRegistry,
  renameHostFromSettings,
} from "../support/helpers/hosts";
import {
  openSettingsSection,
  openSettingsHost,
  openHostSection,
  clickEditHostLabel,
  expectHostLabelEditMode,
} from "../support/helpers/settings";

test.describe("Settings host page", () => {
  test("keeps the host order changed in Settings after a reload", async ({ page }) => {
    const remoteId = "srv_settings_sort";
    await gotoAppShell(page);
    await addOfflineHostAndReload(page, {
      serverId: remoteId,
      label: "Zulu",
      primaryLabel: "Alpha",
    });
    await openSettings(page);
    await openSettingsSection(page, "hosts");
    const rows = page.getByTestId(/^client-host-row-/);
    await expect(rows.first()).toHaveAttribute("data-testid", `client-host-row-${getServerId()}`);
    const grip = page.getByTestId(`client-host-drag-${remoteId}`);
    await grip.focus();
    await page.keyboard.press("Space");
    await expect(grip).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("ArrowUp");
    await expect(
      page.getByText(`Draggable item ${remoteId} was moved over droppable area ${getServerId()}.`, {
        exact: true,
      }),
    ).toBeAttached();
    await page.keyboard.press("Space");
    await expect(rows.first()).toHaveAttribute("data-testid", `client-host-row-${remoteId}`);
    await reloadPreservingHostRegistry(page);
    await expect(rows.first()).toHaveAttribute("data-testid", `client-host-row-${remoteId}`);
  });

  test("configures STEP Plan speech and keeps its draft after a save failure", async ({
    page,
  }, testInfo) => {
    const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previousConfig = await client.getDaemonConfig();
    const paseoHome = process.env.E2E_PASEO_HOME;
    if (!paseoHome) throw new Error("The isolated E2E daemon home is required");
    const configPath = path.join(paseoHome, "config.json");
    const originalConfigText = await readFile(configPath, "utf8");
    const customUrl = "https://speech.example.test/step_plan/v1";
    try {
      await gotoAppShell(page);
      await openSettings(page);
      await openSettingsHost(page, getServerId());
      await openHostSection(page, getServerId(), "tools");
      await expect(page.getByTestId("speech-settings")).toBeVisible();
      await page.getByTestId("dictation-official").click();
      await page
        .getByTestId("speech-provider")
        .getByLabel("Recognition service", { exact: true })
        .click();
      await page.getByText("STEP Plan", { exact: true }).click();
      await expect(page.getByTestId("speech-model")).toHaveValue("stepaudio-2.5-asr");
      await expect(page.getByTestId("speech-language")).toHaveValue("zh");
      await expect(page.getByTestId("speech-base-url")).toHaveValue(
        "https://api.stepfun.com/step_plan/v1",
      );
      await expect(page.getByTestId("speech-base-url")).toBeDisabled();

      await page
        .getByTestId("speech-endpoint-mode")
        .getByLabel("Endpoint", { exact: true })
        .click();
      await page.getByText("Custom endpoint", { exact: true }).click();
      await page.getByTestId("speech-base-url").fill(customUrl);
      await page.getByTestId("speech-api-key").fill("speech-e2e-placeholder-key");

      // A malformed file rejects the real config update while the daemon stays online.
      await writeFile(configPath, "{invalid json\n");
      await page.getByTestId("speech-save").click();
      await expect(page.getByTestId("speech-save-error")).toContainText("Invalid JSON");
      await expect(page.getByTestId("speech-base-url")).toHaveValue(customUrl);
      await expect(page.getByTestId("speech-api-key")).toHaveValue("speech-e2e-placeholder-key");
      await expect(page.getByTestId("speech-save")).toBeEnabled();

      await writeFile(configPath, originalConfigText);
      await page.getByTestId("speech-save").click();
      await expect(page.getByTestId("speech-save-status")).toHaveText(
        "Saved. Restart the host daemon to apply.",
      );
      await expect(page.getByTestId("speech-save-error")).toHaveCount(0);
      await expect
        .poll(async () => (await client.getDaemonConfig()).config.speech)
        .toMatchObject({
          dictation: {
            service: "custom",
            provider: "stepfun",
            model: "stepaudio-2.5-asr",
            language: "zh",
          },
          stepfun: { baseUrl: customUrl, hasApiKey: true },
        });
      await expect(page.getByTestId("speech-provider")).toContainText("STEP Plan");
      await expect(page.getByTestId("speech-api-key")).toHaveValue("");

      // Editing a newly saved key must keep the first character.
      await page.getByTestId("speech-api-key").fill("r");
      await expect(page.getByTestId("speech-api-key")).toHaveValue("r");
      await page.reload();
      await expect(page.getByTestId("speech-provider")).toContainText("STEP Plan");
      await expect(page.getByTestId("speech-base-url")).toHaveValue(customUrl);
      await expect(page.getByTestId("speech-api-key")).toHaveValue("");
      await page.screenshot({
        path: testInfo.outputPath("speech-settings-persisted.png"),
        fullPage: true,
      });
    } finally {
      await writeFile(configPath, originalConfigText);
      try {
        if (previousConfig.config.speech)
          await client.patchDaemonConfig({ speech: previousConfig.config.speech });
      } finally {
        await client.close().catch(() => undefined);
      }
    }
  });

  test("renames a manual host without an account and keeps its name after reload", async ({
    page,
  }) => {
    await gotoAppShell(page);
    await openHostAppearanceSettings(page, getServerId());
    await renameHostFromSettings(page, "Local development Mac");
    await expect(page.getByTestId("host-appearance-preview")).toContainText(
      "Local development Mac",
    );
    await reloadPreservingHostRegistry(page);
    await expect(page.getByTestId("host-appearance-preview")).toContainText(
      "Local development Mac",
    );
    await clickEditHostLabel(page);
    await expectHostLabelEditMode(page, "Local development Mac");
  });

  test("saves manual host visibility locally and preserves it after reload", async ({ page }) => {
    await gotoAppShell(page);
    await openHostAppearanceSettings(page, getServerId());
    const toggle = page.getByTestId("host-appearance-visible-switch");
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await reloadPreservingHostRegistry(page);
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("host-visibility-error")).toHaveCount(0);
  });

  test("shows a cached account visibility save failure without changing the switch", async ({
    page,
  }) => {
    await gotoAppShell(page);
    await openHostAppearanceSettings(page, getServerId());
    // Keep a cached account import while its directory is unavailable.
    await page.evaluate((serverId) => {
      localStorage.setItem("clawmuse.account.managed-hosts.v1", JSON.stringify([serverId]));
    }, getServerId());
    await page.context().setOffline(true);
    try {
      const toggle = page.getByTestId("host-appearance-visible-switch");
      await toggle.click();
      await expect(page.getByTestId("host-visibility-error")).toBeVisible();
      await expect(toggle).toHaveAttribute("aria-checked", "true");
      await expect(toggle).toBeEnabled();
      // Returning this host to manual management makes retry independent of Hub connectivity.
      await page.evaluate(() => localStorage.setItem("clawmuse.account.managed-hosts.v1", "[]"));
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      await expect(page.getByTestId("host-visibility-error")).toHaveCount(0);
    } finally {
      await page.context().setOffline(false);
    }
  });
});
