import { createHostClient } from "@getpaseo/client/node";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import {
  addDirectHostFromSettings,
  openSettingsHostSection,
  selectSettingsHost,
} from "../support/helpers/settings";
import { test, expect } from "../support/fixtures";
import { parseConnectionOfferFromUrl } from "@getpaseo/protocol/connection-offer";
import { startLocalWorkerRelay } from "../support/helpers/local-elixir-relay";
import { saveLinkedHostBeforeLoad } from "../support/helpers/host-confirmation";
import { openSettingsHost } from "../support/helpers/settings";
import { startTailscaleTestDaemon } from "../support/helpers/tailscale-daemon";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import {
  expectPairingOffer,
  cancelTailscaleTurnOff,
  confirmTailscaleTurnOff,
  connectThroughTailscale,
  disableTailscale,
  enableTailscale,
  expectTailscaleAddress,
  expectTailscaleAvailable,
  expectTailscaleRowLoadsOn,
  expectTailscaleUnavailable,
  observeDaemonStatusPolling,
  openSetupMobileStep,
  refreshTailscaleAvailability,
  slowConnectionToHost,
  expectTailscaleUpdateRequired,
  expectCompletePairingQr,
  expectConnectedClientRow,
  expectRelayConsent,
  expandConnectedClientRow,
  openCompactPairDeviceModal,
  openDevicesPage,
  openPairDeviceModal,
  preparePairingHost,
  returnFromRelayToWaysToConnect,
} from "../support/helpers/pair-device";

test("lists connected clients with scopes and navigates Pair a device → Relay → Back", async ({
  page,
}) => {
  const daemon = await startIsolatedHostDaemon("pair-device-connected-clients", {
    mutableRelay: { enabled: true },
  });
  const viewer = createHostClient(`127.0.0.1:${daemon.port}`, {
    clientId: "cid_e2e_phone_viewer",
    clientType: "mobile",
    appVersion: "0.18.1",
    clientInfo: { name: "Test Phone", platform: "ios" },
    sessionPermissions: ["daemon.read", "workspace.read"],
    reconnect: { enabled: false },
  });
  try {
    await openDevicesPage(page, daemon);
    await expectConnectedClientRow(page, "This device", "Full access");
    await expandConnectedClientRow(page, "This device");
    await expect(
      page
        .getByTestId("devices-connected-clients-card")
        .getByText("access.manage", { exact: true }),
    ).toBeVisible();

    await viewer.connect();
    await expectConnectedClientRow(page, "Test Phone", "Read-only");

    await openPairDeviceModal(page);
    await expectPairingOffer(page);
    await returnFromRelayToWaysToConnect(page);
  } finally {
    await viewer.close();
    await daemon.close();
  }
});

test("opens relay consent in browser web", async ({ page }) => {
  const daemon = await startIsolatedHostDaemon("pair-device-browser-relay-off", {
    mutableRelay: { enabled: false },
  });
  try {
    await preparePairingHost(page, daemon);
    await openPairDeviceModal(page);
    await expectRelayConsent(page);
  } finally {
    await daemon.close();
  }
});

test("a paired relay host recovers after an outage and can be removed while offline", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const relay = await startLocalWorkerRelay();
  const daemon = await startIsolatedHostDaemon("srv_relay_recovery", {
    mutableRelay: { enabled: true, endpoint: relay.endpoint },
  });
  try {
    await preparePairingHost(page, daemon);
    await openPairDeviceModal(page);
    await expectPairingOffer(page);
    const offer = parseConnectionOfferFromUrl(
      await page.getByRole("textbox", { name: "Pairing link" }).inputValue(),
    );
    if (!offer) throw new Error("Invalid real daemon pairing offer");
    await saveLinkedHostBeforeLoad(page, {
      serverId: offer.serverId,
      relayEndpoint: offer.relay.endpoint,
      daemonPublicKeyB64: offer.daemonPublicKeyB64,
    });
    await page.reload();
    await openSettings(page);
    await selectSettingsHost(page, daemon.serverId);
    await openSettingsHost(page, daemon.serverId);
    const identity = page.getByTestId("host-page-identity");
    await expect(identity).toContainText("Online", { timeout: 30_000 });

    const connectionRoute = identity.getByTestId("host-connection-route-code");
    // This local relay has no fresh private-carrier route observation.
    await expect(connectionRoute).toHaveText("--");
    await expect(page.getByTestId("host-connection-route")).toHaveCount(0);
    await relay.stop();
    await expect(page.getByTestId("host-page-reconnect")).toBeVisible();
    await expect(connectionRoute).toHaveCount(0);
    await relay.start();
    await expect(identity).toContainText("Online", { timeout: 45_000 });
    await expect(page.getByTestId("host-connection-error")).toHaveCount(0);

    await relay.stop();
    await expect(page.getByTestId("host-page-reconnect")).toBeEnabled({ timeout: 30_000 });
    await page.getByTestId("host-page-reconnect").click();
    await relay.start();
    await expect(identity).toContainText("Online", { timeout: 45_000 });

    await relay.stop();
    await page.goto("/open-project");
    await page.getByTestId(`manage-host-${daemon.serverId}`).click({ timeout: 30_000 });
    const card = page.getByTestId("host-page-connections-card");
    await expect(card).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("relay-offline-desktop.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(card.getByRole("button", { name: "Remove", exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("relay-offline-mobile.png") });
    await card.getByRole("button", { name: "Remove", exact: true }).click();
    await page.getByTestId("remove-connection-confirm").click();
    await expect
      .poll(() =>
        page.evaluate((serverId) => {
          const hosts = JSON.parse(
            localStorage.getItem("@paseo:daemon-registry") ?? "[]",
          ) as Array<{ serverId: string }>;
          for (const host of hosts) if (host.serverId === serverId) return true;
          return false;
        }, daemon.serverId),
      )
      .toBe(false);
  } finally {
    await daemon.close();
    await relay.close();
  }
});

test("keeps the pairing QR code inside its compact tile", async ({ page }, testInfo) => {
  const daemon = await startIsolatedHostDaemon("pair-device-browser-compact", {
    mutableRelay: { enabled: true },
  });
  try {
    await openDevicesPage(page, daemon);
    await page.setViewportSize({ width: 320, height: 568 });
    await openCompactPairDeviceModal(page);
    await expectPairingOffer(page);

    await expectCompletePairingQr(page);
    await page.screenshot({ path: testInfo.outputPath("pairing-compact.png") });
  } finally {
    await daemon.close();
  }
});

test("asks for a host update when Tailscale controls are unavailable", async ({ page }) => {
  const daemon = await startIsolatedHostDaemon("pair-device-browser-old-host", {
    publishedVersion: "0.13.0-beta.2",
  });
  try {
    await gotoAppShell(page);
    await openSettings(page);
    await addDirectHostFromSettings(page, { host: "127.0.0.1", port: daemon.port });
    await selectSettingsHost(page, daemon.serverId);
    await openSettingsHostSection(page, daemon.serverId, "devices");
    await expectTailscaleUpdateRequired(page);
  } finally {
    await daemon.close();
  }
});

test("turns Tailscale on and off from Devices, asking first over Tailscale", async ({
  page,
  baseURL,
}, testInfo) => {
  test.skip(process.platform !== "linux", "Uses a second IPv4 loopback address");
  // The journey opens Devices or the setup six times, two of them over a slowed connection.
  test.setTimeout(180_000);
  if (!baseURL) throw new Error("Expected the app base URL");
  const daemon = await startTailscaleTestDaemon(baseURL);
  try {
    await preparePairingHost(page, daemon);
    await enableTailscale(page);
    await expectTailscaleAddress(page, daemon.tailscaleAddress);
    await page.screenshot({ path: testInfo.outputPath("devices.png") });

    await test.step("While its status loads, the row never shows Tailscale off", async () => {
      const address = daemon.tailscaleAddress;
      await expectTailscaleRowLoadsOn(page, address, () => preparePairingHost(page, daemon));
      await expectTailscaleRowLoadsOn(page, address, () => openSetupMobileStep(page, daemon));
      const restoreSpeed = await slowConnectionToHost(page, daemon.port, 300);
      await expectTailscaleRowLoadsOn(page, address, () => openSetupMobileStep(page, daemon));
      await expectTailscaleRowLoadsOn(page, address, () => preparePairingHost(page, daemon));
      await test.step("Turning Tailscale off and back on settles over a slow connection", async () => {
        await disableTailscale(page, address);
        await enableTailscale(page);
        await expectTailscaleAddress(page, address);
      });
      restoreSpeed();
    });

    await disableTailscale(page, daemon.tailscaleAddress);

    await test.step("Over Tailscale, turning it off asks first and Cancel changes nothing", async () => {
      await enableTailscale(page);
      await connectThroughTailscale(page, daemon);
      await cancelTailscaleTurnOff(page, daemon.tailscaleAddress);
    });
    await test.step("Confirming turns it off and cuts this connection", async () => {
      await confirmTailscaleTurnOff(page, daemon.tailscaleAddress);
    });
  } finally {
    await daemon.close();
  }
});

test("refreshes Tailscale availability in place after Tailscale starts", async ({
  page,
  baseURL,
}) => {
  test.skip(process.platform !== "linux", "Uses a second IPv4 loopback address");
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("Expected the app base URL");
  const daemon = await startTailscaleTestDaemon(baseURL, { initialAvailable: false });
  const statusPolling = observeDaemonStatusPolling(page, daemon.port);
  try {
    await preparePairingHost(page, daemon);
    await expectTailscaleUnavailable(page);

    await test.step("Refreshing while still unavailable shows progress and stays unavailable", async () => {
      const restoreSpeed = await slowConnectionToHost(page, daemon.port, 250);
      await preparePairingHost(page, daemon);
      await expectTailscaleUnavailable(page);
      await refreshTailscaleAvailability(page);
      await page.getByRole("button", { name: "Refreshing...", exact: true }).waitFor();
      await expectTailscaleUnavailable(page);
      restoreSpeed();
    });

    await test.step("Refreshing after Tailscale starts enables the switch in place", async () => {
      await statusPolling.waitForFreshPollWindow();
      await daemon.setTailscaleAvailable(true);
      const refreshRequest = statusPolling.waitForStatusRequest(1_000);
      await refreshTailscaleAvailability(page);
      await refreshRequest;
      await expectTailscaleAvailable(page, { timeout: 1_000 });
      await enableTailscale(page);
      await expectTailscaleAddress(page, daemon.tailscaleAddress);
      await disableTailscale(page, daemon.tailscaleAddress);
    });

    await test.step("Setup mobile step also refreshes Tailscale availability in place", async () => {
      await daemon.setTailscaleAvailable(false);
      await openSetupMobileStep(page, daemon);
      await expectTailscaleUnavailable(page);
      await statusPolling.waitForFreshPollWindow();
      await daemon.setTailscaleAvailable(true);
      const refreshRequest = statusPolling.waitForStatusRequest(1_000);
      await refreshTailscaleAvailability(page);
      await refreshRequest;
      await expectTailscaleAvailable(page, { timeout: 1_000 });
    });
  } finally {
    await daemon.close();
  }
});
