import { readFile, writeFile, mkdir, rename, rm } from "node:fs/promises";
import {
  openGlobalNewWorkspaceComposer,
  fillNewWorkspaceDraft,
  expectNewWorkspaceDraft,
} from "../support/helpers/new-workspace";
import path from "node:path";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import { expect, test } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { TEST_HOST_LABEL } from "../support/helpers/daemon-registry";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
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
  expectSettingsHeader,
  expectProviderNotOnHost,
  expectProviderPageLoaded,
  gotoProviderPage,
  openClientHostSettings,
  openSettingsHost,
  openHostSection,
  expectHostLabelDisplayed,
  clickEditHostLabel,
  expectHostLabelEditMode,
  expectHostConnectionsCard,
  expectHostInjectMcpCard,
  expectHostActionCards,
  expectHostProvidersCard,
  expectHostNoDaemonLifecycleRow,
  expectRetiredSidebarSectionsAbsent,
  expectHostPageVisible,
  seedSavedSettingsHosts,
  selectSettingsHost,
  expectNoHostRefusalSheet,
  expectHostRefusalSheet,
  dismissHostRefusalSheet,
  expectHostPasswordRefusalInline,
  reopenHostPasswordRefusalSheet,
  submitHostRefusalPassword,
  expectHostRefusalPasswordError,
  addDirectHostFromSettings,
  expectAddHostFieldDrawnAsInput,
  selectHostConnectionType,
  expectHostOnlineWithoutError,
  expectIdleAgentRelease,
  editRestartRecoveryPrompt,
  expectRestartRecoveryEnabled,
  expectRestartRecoveryPrompt,
  setRestartRecoveryEnabled,
  setIdleAgentRelease,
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

  test("visits host settings and opens the label editor", async ({ page }) => {
    const serverId = getServerId();
    await gotoAppShell(page);
    await openSettings(page);
    await test.step("client host detail shows the seeded connection endpoint and label editor", async () => {
      await openClientHostSettings(page, serverId);
      await expectHostConnectionsCard(page);
      await expectHostLabelDisplayed(page);
      await clickEditHostLabel(page);
      await expectHostLabelEditMode(page, TEST_HOST_LABEL);
      await page.keyboard.press("Escape");
    });
    await test.step("tools section shows the inject MCP toggle", async () => {
      await openHostSection(page, serverId, "tools");
      await expectSettingsHeader(page, "Tools & prompts");
      await expectHostInjectMcpCard(page);
    });
    await test.step("providers section shows the providers card", async () => {
      await expectHostProvidersCard(page, serverId);
      await expectSettingsHeader(page, "Providers");
    });
    await test.step("daemon section shows restart and client host shows remove", async () => {
      await openHostSection(page, serverId, "daemon");
      await expectSettingsHeader(page, "Daemon");
      await expectHostActionCards(page, serverId);
    });
    await test.step("daemon section does not render daemon lifecycle controls for a remote daemon", async () => {
      await openHostSection(page, serverId, "daemon");

      await expectHostNoDaemonLifecycleRow(page);
    });
    await test.step("settings sidebar exposes the flat App and Host section rows", async () => {
      await expectRetiredSidebarSectionsAbsent(page);
    });
  });

  test("a failed remote daemon update remains visible in the host UI", async ({
    page,
    outdatedDaemon,
  }) => {
    await seedSavedSettingsHosts(page, [outdatedDaemon]);
    await page.reload();
    await openSettings(page);
    await openSettingsHost(page, outdatedDaemon.serverId);
    await openHostSection(page, outdatedDaemon.serverId, "daemon");

    page.once("dialog", (dialog) => dialog.accept());
    const updateButton = page.getByTestId("host-page-update-button");
    await updateButton.click();

    await expect(
      updateButton.filter({ hasText: /Preparing update|Downloading packages|Installing/ }),
    ).toBeDisabled();

    const updateFailure = page.getByTestId("host-page-update-error");
    await expect(updateFailure).toBeVisible();
    await expect(updateFailure).toContainText("Update failed");
    await expect(updateFailure).toContainText("Failed to update the daemon:");
    await expect(updateButton).toBeEnabled();
  });

  test("a saved host rejected for its password reconnects in place from its settings page", async ({
    page,
  }) => {
    const password = "e2e host password";
    const daemon = await startIsolatedHostDaemon("srv_e2e_password_host", {
      environment: { ...process.env, PASEO_PASSWORD: password },
    });
    try {
      await seedSavedSettingsHosts(page, [
        {
          serverId: getServerId(),
          label: TEST_HOST_LABEL,
          endpoint: `127.0.0.1:${getE2EDaemonPort()}`,
        },
        {
          serverId: daemon.serverId,
          label: "Password host",
          endpoint: `127.0.0.1:${daemon.port}`,
        },
      ]);
      await page.reload();
      await openSettings(page);

      await test.step("background refusal stays quiet until the host page is opened", async () => {
        await expectNoHostRefusalSheet(page);
        await openClientHostSettings(page, daemon.serverId);
        await expectHostRefusalSheet(page, {
          title: "Password required",
          hostLabel: "Password host",
        });
      });

      await test.step("dismissing leaves an inline password prompt that reopens the sheet", async () => {
        await dismissHostRefusalSheet(page);
        await expectHostPasswordRefusalInline(page, "Password required");
        await reopenHostPasswordRefusalSheet(page);
      });

      await test.step("a wrong password stays inline and the right password brings the host online", async () => {
        await submitHostRefusalPassword(page, "wrong password");
        await expectHostRefusalPasswordError(page, "Incorrect password");
        await submitHostRefusalPassword(page, password);
        await expectNoHostRefusalSheet(page);
        await expect(page.getByTestId("host-connection-error")).toHaveCount(0);
        await selectSettingsHost(page, daemon.serverId);
        await openHostSection(page, daemon.serverId, "daemon");
        await expectHostOnlineWithoutError(page);
      });
    } finally {
      await daemon.close();
    }
  });

  test("idle agent release changes live on one host and stays saved without restarting", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const primaryServerId = getServerId();
    const daemon = await startIsolatedHostDaemon("srv_e2e_idle_agent_release");
    const client = await connectDaemonClient<DaemonClient>({
      clientIdPrefix: "idle-release-settings",
      port: daemon.port,
    });
    const originalPid = (await client.getDaemonStatus()).pid;
    const expectLiveSavedSetting = async (enabled: boolean) => {
      const saved = JSON.parse(await readFile(path.join(daemon.paseoHome, "config.json"), "utf8"));
      expect(saved.agents.idleRuntimeCleanup).toBe(enabled);
      expect((await client.getDaemonConfig()).config.idleRuntimeCleanup).toBe(enabled);
      expect((await client.reloadDaemonConfig()).restartRequiredPaths).toEqual([]);
      expect((await client.getDaemonStatus()).pid).toBe(originalPid);
    };
    const hosts = [
      {
        serverId: primaryServerId,
        label: TEST_HOST_LABEL,
        endpoint: `127.0.0.1:${getE2EDaemonPort()}`,
      },
      {
        serverId: daemon.serverId,
        label: "Idle release host",
        endpoint: `127.0.0.1:${daemon.port}`,
      },
    ];
    const openHostAgentsInFreshApp = async (serverId: string) => {
      await seedSavedSettingsHosts(page, hosts);
      await page.reload();
      await openSettings(page);
      await selectSettingsHost(page, serverId);
      await openHostSection(page, serverId, "daemon");
    };
    try {
      await test.step("idle agent release starts on and turns off", async () => {
        await openHostAgentsInFreshApp(daemon.serverId);
        await expectIdleAgentRelease(page, true);
        await setIdleAgentRelease(page, false);
        await expectLiveSavedSetting(false);
      });

      await test.step("a fresh app reads the saved setting from the same running host", async () => {
        await openHostAgentsInFreshApp(daemon.serverId);
        await expectIdleAgentRelease(page, false);
        await expectLiveSavedSetting(false);
        await setIdleAgentRelease(page, true);
        await expectLiveSavedSetting(true);
        await setIdleAgentRelease(page, false);
      });

      await test.step("other hosts keep their own setting", async () => {
        await selectSettingsHost(page, primaryServerId);
        await openHostSection(page, primaryServerId, "daemon");
        await expectIdleAgentRelease(page, true);
        await expectLiveSavedSetting(false);
      });
    } finally {
      await client.close();
      await daemon.close();
    }
  });

  test("a failed idle release save stays visible and retry applies it live", async ({ page }) => {
    const daemon = await startIsolatedHostDaemon("srv_e2e_idle_release_failure");
    const configPath = path.join(daemon.paseoHome, "config.json");
    try {
      await seedSavedSettingsHosts(page, [
        { serverId: daemon.serverId, label: "Failure host", endpoint: `127.0.0.1:${daemon.port}` },
      ]);
      await page.reload();
      await openSettings(page);
      await openHostSection(page, daemon.serverId, "daemon");
      await expectIdleAgentRelease(page, true);
      // A real filesystem failure, with the daemon and RPC path intact.
      await rename(configPath, `${configPath}.saved`);
      await mkdir(configPath);
      await page.getByRole("switch", { name: "Release idle agents" }).click();
      await expect(page.getByTestId("host-page-idle-runtime-cleanup-error")).toContainText(
        "Failed to read",
      );
      await expectIdleAgentRelease(page, true);
      await rm(configPath, { recursive: true });
      await rename(`${configPath}.saved`, configPath);
      await setIdleAgentRelease(page, false);
      await expect(page.getByTestId("host-page-idle-runtime-cleanup-error")).toHaveCount(0);
    } finally {
      await daemon.close();
    }
  });

  test("navigating to /settings/hosts/[serverId] redirects to the daemon section", async ({
    page,
  }) => {
    const serverId = getServerId();

    await gotoAppShell(page);
    await page.goto(`/settings/hosts/${encodeURIComponent(serverId)}`);

    await expectHostPageVisible(page, serverId);
    await expectSettingsHeader(page, "Daemon");
    await expectHostActionCards(page, serverId);
    await expectHostLabelDisplayed(page);
  });
});

test.describe("provider page from its URL", () => {
  test("loads a provider's page on a cold visit", async ({ page }) => {
    await gotoAppShell(page);
    await gotoProviderPage(page, getServerId(), "claude");
    await expectProviderPageLoaded(page, "Claude");
  });

  test("says a provider the host doesn't have isn't on this host", async ({ page }) => {
    await gotoAppShell(page);
    await gotoProviderPage(page, getServerId(), "not-a-provider");
    await expectProviderNotOnHost(page);
  });
});

test("restart recovery defaults on and persists opt-out and custom prompt", async ({ page }) => {
  const serverId = getServerId();
  await gotoAppShell(page);
  await openSettings(page);
  await openSettingsHost(page, serverId);
  await openHostSection(page, serverId, "daemon");
  await expectRestartRecoveryEnabled(page, true);
  await expectRestartRecoveryPrompt(page, "Resume working.");
  await editRestartRecoveryPrompt(page, "Continue the interrupted work.");
  await setRestartRecoveryEnabled(page, false);
  await page.reload();
  await expectRestartRecoveryEnabled(page, false);
  await setRestartRecoveryEnabled(page, true);
  await page.reload();
  await expectRestartRecoveryEnabled(page, true);
  await expectRestartRecoveryPrompt(page, "Continue the interrupted work.");
  await editRestartRecoveryPrompt(page, "Resume working.");
});

test("sidebar Add host preserves its caller and stays closed after theme changes", async ({
  page,
}) => {
  await gotoAppShell(page);
  await expect(page).toHaveURL(/\/open-project$/);
  const originalUrl = page.url();
  await openSidebarAddHost(page);
  await expect(page).toHaveURL(originalUrl);
  await closeAddHostAndChangeTheme(page);
  await expect(page.getByRole("button", { name: "Direct connection", exact: true })).toBeHidden();
  await expect(page).toHaveURL(originalUrl);
});

async function openSidebarAddHost(page: import("@playwright/test").Page) {
  await page.getByRole("button", { name: "Hosts", exact: true }).click();
  await page.getByRole("button", { name: "Add host", exact: true }).click();
  await expect(page.getByRole("button", { name: "Direct connection", exact: true })).toBeVisible();
}

async function closeAddHostAndChangeTheme(page: import("@playwright/test").Page) {
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByRole("button", { name: "Direct connection", exact: true })).toBeHidden();
  await page.keyboard.press("Control+Alt+t");
}

test("Add host draws its text fields as bordered inputs", async ({ page }) => {
  await gotoAppShell(page);

  await test.step("the pairing link field", async () => {
    await openSidebarAddHost(page);
    await selectHostConnectionType(page, "relay");
    await expectAddHostFieldDrawnAsInput(page, "pair-link-input");
    await page.getByTestId("pair-link-cancel").click();
  });

  await test.step("the direct connection fields", async () => {
    await selectHostConnectionType(page, "direct");
    await expectAddHostFieldDrawnAsInput(page, "direct-host-input");
    await expectAddHostFieldDrawnAsInput(page, "direct-port-input");
    await expectAddHostFieldDrawnAsInput(page, "direct-password-input");
  });
});

test("Space toggles the focused Use SSL checkbox in the direct host form", async ({ page }) => {
  await gotoAppShell(page);
  await openSidebarAddHost(page);
  await selectHostConnectionType(page, "direct");
  const checkbox = page.getByRole("checkbox", { name: "Use SSL", exact: true });
  const initial = await checkbox.isChecked();
  await checkbox.focus();
  await checkbox.press("Space");
  await expect(checkbox).toBeChecked({ checked: !initial });
  await expect(checkbox).toBeFocused();
  await checkbox.press("Space");
  await expect(checkbox).toBeChecked({ checked: initial });
});

test("sidebar Add host completes without navigating", async ({ page }) => {
  await gotoAppShell(page);
  await expect(page).toHaveURL(/\/open-project$/);
  const originalUrl = page.url();
  await openSidebarAddHost(page);
  await connectToTestHost(page);
  await expect(page).toHaveURL(originalUrl);
  await expect(page.getByRole("button", { name: "Hosts", exact: true })).toBeVisible();
});

test("Settings Add host opens the saved host detail", async ({ page }) => {
  await gotoAppShell(page);
  await openSettings(page);
  await addDirectHostFromSettings(page, { host: "127.0.0.1", port: Number(getE2EDaemonPort()) });
  await expect(page.getByTestId("host-page-connections-card")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/settings/device-hosts/${getServerId()}$`));
});

test("New workspace Add host preserves the prompt after connecting", async ({ page }) => {
  await gotoAppShell(page);
  await openGlobalNewWorkspaceComposer(page);
  await fillNewWorkspaceDraft(page, "Keep this unfinished prompt while I add a host.");
  const originalUrl = page.url();
  await openNewWorkspaceAddHost(page);
  await expect(page).toHaveURL(originalUrl);
  await connectToTestHost(page);
  await expect(page).toHaveURL(originalUrl);
  await expectNewWorkspaceDraft(page, "Keep this unfinished prompt while I add a host.");
});

async function openNewWorkspaceAddHost(page: import("@playwright/test").Page) {
  await page.getByTestId("host-picker-trigger").click();
  await page.getByRole("button", { name: "Add host", exact: true }).click();
}

async function connectToTestHost(page: import("@playwright/test").Page) {
  await page.getByRole("button", { name: "Direct connection", exact: true }).click();
  await page.getByRole("textbox", { name: "Host", exact: true }).fill("127.0.0.1");
  await page.getByRole("textbox", { name: "Port", exact: true }).fill(String(getE2EDaemonPort()));
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByTestId("add-host-modal")).toBeHidden({ timeout: 30_000 });
}
