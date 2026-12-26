import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { connect as connectNet } from "node:net";
import { join } from "node:path";
import { WebSocket } from "ws";
import type { DaemonClient, DaemonClientConfig } from "@getpaseo/client/internal/daemon-client";
import type { ConnectionOffer } from "@getpaseo/protocol/connection-offer";
import { readOwnerEndpointFromHome } from "../../server/src/server/test-utils/owner-request";
import { loadDaemonClientConstructor } from "../../app/e2e/support/helpers/daemon-client-loader";
import { createNodeWebSocketFactory } from "../../app/e2e/support/helpers/node-ws-factory";
import { expect, test } from "../../app/e2e/support/fixtures";
import {
  startIsolatedHostDaemon,
  type IsolatedHostDaemon,
} from "../../app/e2e/support/helpers/isolated-host-daemon";
import { reloadPreservingHostRegistry } from "../../app/e2e/support/helpers/hosts";
import {
  cancelPairOrInviteSheet,
  closePairOrInviteSheet,
  submitInvite,
  enableRelayInPairOrInvite,
  expectDaemonPidUnchanged,
  expectEnableRelayFailure,
  expectPairingOffer,
  expectRelayOffInPairOrInvite,
  expectNoAddressToShare,
  expectHostHasNoInvitations,
  observeDaemonConfigWrites,
  openAccountFromHome,
  openCompactPairDeviceModal,
  openDevicesPage,
  observePairingOfferRequests,
  openPairOrInviteSheet,
  prepareLocalPairingHost,
  selectDevicesHost,
} from "../../app/e2e/support/helpers/pair-device";

test.describe("local device relay pairing", () => {
  let relayOffDaemon: IsolatedHostDaemon;
  let relayEnableDaemon: IsolatedHostDaemon;
  let relayOverrideDaemon: IsolatedHostDaemon;
  let relayEnabledDaemon: IsolatedHostDaemon;
  let invalidRelayDaemon: IsolatedHostDaemon;

  test.beforeAll(async () => {
    [
      relayOffDaemon,
      relayEnableDaemon,
      relayOverrideDaemon,
      relayEnabledDaemon,
      invalidRelayDaemon,
    ] = await Promise.all([
      startIsolatedHostDaemon("pair-device-relay-off", {
        mutableRelay: { enabled: false },
      }),
      startIsolatedHostDaemon("pair-device-relay-enable", {
        mutableRelay: { enabled: false },
      }),
      startIsolatedHostDaemon("pair-device-relay-override"),
      startIsolatedHostDaemon("pair-device-relay-enabled", {
        mutableRelay: { enabled: true },
      }),
      startIsolatedHostDaemon("pair-device-relay-invalid", {
        mutableRelay: { enabled: false, endpoint: "invalid-endpoint" },
      }),
    ]);
  });

  test.afterAll(async () => {
    await Promise.all([
      relayOffDaemon.close(),
      relayEnableDaemon.close(),
      relayOverrideDaemon.close(),
      relayEnabledDaemon.close(),
      invalidRelayDaemon.close(),
    ]);
  });

  test("offers to turn relay on and creates no invite when cancelled", async ({ page }) => {
    await prepareLocalPairingHost(page, relayOffDaemon);
    await openPairOrInviteSheet(page);
    await expectRelayOffInPairOrInvite(page);
    await cancelPairOrInviteSheet(page);
    await expectHostHasNoInvitations(relayOffDaemon);
    await openPairOrInviteSheet(page);
    await expectRelayOffInPairOrInvite(page);
  });

  test("opens account connection from the home screen", async ({ page }) => {
    await prepareLocalPairingHost(page, relayOffDaemon);
    await openAccountFromHome(page);
    const modal = page.getByTestId("clawmuse-account-dialog");
    await expect(modal.getByText("ClawMuse account", { exact: true })).toBeVisible();
    await expect(modal.getByRole("button", { name: "Close", exact: true })).toBeVisible();
  });

  test("invites through the selected remote host", async ({ page }) => {
    await prepareLocalPairingHost(page, relayOffDaemon, [
      {
        serverId: relayEnabledDaemon.serverId,
        label: "Remote pairing host",
        endpoint: `127.0.0.1:${relayEnabledDaemon.port}`,
      },
    ]);
    await selectDevicesHost(page, relayEnabledDaemon.serverId);
    await openPairOrInviteSheet(page);
    await submitInvite(page);
    await expectPairingOffer(page, relayEnabledDaemon);
    await closePairOrInviteSheet(page);
  });

  test("turns relay on live and invites again after reload", async ({ page }) => {
    const daemonPid = relayEnableDaemon.getPid();
    await prepareLocalPairingHost(page, relayEnableDaemon);
    await openPairOrInviteSheet(page);
    await enableRelayInPairOrInvite(page);
    await submitInvite(page);
    await expectPairingOffer(page, relayEnableDaemon);
    expectDaemonPidUnchanged(daemonPid, relayEnableDaemon.getPid());
    await closePairOrInviteSheet(page);
    await reloadPreservingHostRegistry(page);
    await openPairOrInviteSheet(page);
    await submitInvite(page);
    await expectPairingOffer(page, relayEnableDaemon);
    await closePairOrInviteSheet(page);
  });

  test("keeps relay actionable when a launch override rejects enable", async ({ page }) => {
    const configWrites = observeDaemonConfigWrites(page, relayOverrideDaemon);
    await prepareLocalPairingHost(page, relayOverrideDaemon);
    await openPairOrInviteSheet(page);
    await expectRelayOffInPairOrInvite(page);
    await expectEnableRelayFailure(page, configWrites);
    await expectEnableRelayFailure(page, configWrites);
  });

  test("keeps relay actionable when relay transport startup fails", async ({ page }) => {
    const configWrites = observeDaemonConfigWrites(page, invalidRelayDaemon);
    await prepareLocalPairingHost(page, invalidRelayDaemon);
    await openPairOrInviteSheet(page);
    await expectRelayOffInPairOrInvite(page);
    await expectEnableRelayFailure(page, configWrites, "Invalid host:port");
    await expectEnableRelayFailure(page, configWrites, "Invalid host:port");
  });

  test("invites immediately when relay is already enabled", async ({ page }) => {
    await prepareLocalPairingHost(page, relayEnabledDaemon);
    await openPairOrInviteSheet(page);
    await submitInvite(page);
    await expectPairingOffer(page, relayEnabledDaemon);
    await closePairOrInviteSheet(page);
  });

  test("offers no invite when the host cannot report an address", async ({
    page,
    relayConfigOutdatedDaemon,
  }) => {
    const expectNoUnsupportedRequest = observePairingOfferRequests(page, relayConfigOutdatedDaemon);
    await prepareLocalPairingHost(page, relayConfigOutdatedDaemon);
    await openPairOrInviteSheet(page);
    await expectNoAddressToShare(page);
    expectNoUnsupportedRequest();
  });
});

test("initializes controlled-only relay pairing, shows save errors, and approves a persistent manager", async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(120000);
  const daemon = await startIsolatedHostDaemon("controlled-only-browser", {
    mutableRelay: { enabled: false },
  });
  const clients: DaemonClient[] = [];
  const localSockets = new Map<string, WebSocket>();
  const configPath = join(daemon.paseoHome, "config.json");
  const originalConfig = await readFile(configPath, "utf8");
  const ownerEndpoint = readOwnerEndpointFromHome(daemon.paseoHome);
  if (!ownerEndpoint) throw new Error("Expected isolated daemon ownerEndpoint");
  const emitLocalTransportEvent = (payload: Record<string, unknown>) => {
    void page
      .evaluate((event) => {
        const w = window as unknown as {
          __emitLocalTransportEvent?: (p: Record<string, unknown>) => void;
        };
        w.__emitLocalTransportEvent?.(event);
      }, payload)
      .catch(() => undefined);
  };
  const readDaemonStatus = async () => {
    let controlledOnly = false;
    try {
      controlledOnly =
        JSON.parse(await readFile(join(daemon.paseoHome, "remote-access.json"), "utf8"))
          .controlledOnly === true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return {
      serverId: daemon.serverId,
      status: "running",
      listen: `127.0.0.1:${daemon.port}`,
      ownerEndpoint,
      hostname: null,
      pid: daemon.getPid() ?? null,
      home: daemon.paseoHome,
      version: null,
      desktopManaged: true,
      ownedByDesktop: true,
      controlledOnly,
      error: null,
    };
  };
  const openLocalTransport = (args?: Record<string, unknown>) => {
    const sessionId = String(args?.sessionId ?? "");
    const target = args?.target as { transportPath?: string } | undefined;
    const socketPath = target?.transportPath ?? ownerEndpoint;
    const ws = new WebSocket("ws://localhost/ws", {
      createConnection: () => connectNet(socketPath),
    });
    localSockets.set(sessionId, ws);
    ws.on("open", () => emitLocalTransportEvent({ sessionId, kind: "open" }));
    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        emitLocalTransportEvent({
          sessionId,
          kind: "message",
          binaryBase64: buf.toString("base64"),
        });
      } else {
        emitLocalTransportEvent({ sessionId, kind: "message", text: data.toString() });
      }
    });
    ws.on("close", (code, reason) => {
      localSockets.delete(sessionId);
      emitLocalTransportEvent({
        sessionId,
        kind: "close",
        code,
        reason: reason.toString(),
      });
    });
    ws.on("error", (error) => {
      emitLocalTransportEvent({
        sessionId,
        kind: "error",
        error: error.message,
      });
    });
  };
  try {
    // Supply the OS bridge only; all app RPCs use the real isolated daemon over private owner IPC.
    await page.exposeFunction(
      "readRemoteAccessTestBridge",
      async (command: string, args?: Record<string, unknown>) => {
        if (command === "desktop_daemon_status" || command === "start_desktop_daemon") {
          return await readDaemonStatus();
        }
        if (command === "desktop_daemon_logs") {
          return { logPath: "", contents: "" };
        }
        if (command === "get_desktop_settings") {
          return {
            releaseChannel: "stable",
            daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: true },
          };
        }
        if (command === "open_local_daemon_transport") {
          openLocalTransport(args);
          return null;
        }
        if (command === "send_local_daemon_transport_message") {
          const sessionId = String(args?.sessionId ?? "");
          const ws = localSockets.get(sessionId);
          if (ws && ws.readyState === WebSocket.OPEN) {
            if (typeof args?.binaryBase64 === "string") {
              ws.send(Buffer.from(args.binaryBase64, "base64"));
            } else if (typeof args?.text === "string") {
              ws.send(args.text);
            }
          }
          return null;
        }
        if (command === "close_local_daemon_transport") {
          const sessionId = String(args?.sessionId ?? "");
          const ws = localSockets.get(sessionId);
          localSockets.delete(sessionId);
          ws?.close();
          return null;
        }
        return null;
      },
    );
    await page.addInitScript(() => {
      const listeners = new Map<string, Set<(payload: unknown) => void>>();
      const bridge = window as unknown as {
        readRemoteAccessTestBridge: (
          command: string,
          args?: Record<string, unknown>,
        ) => Promise<unknown>;
        __emitLocalTransportEvent?: (payload: Record<string, unknown>) => void;
        paseoDesktop: unknown;
      };
      bridge.__emitLocalTransportEvent = (payload) => {
        for (const listener of listeners.get("local-daemon-transport-event") ?? []) {
          listener(payload);
        }
      };
      bridge.paseoDesktop = {
        platform: "darwin",
        invoke: (command: string, args?: Record<string, unknown>) =>
          bridge.readRemoteAccessTestBridge(command, args),
        getPendingOpenProject: async () => null,
        events: {
          on: async (event: string, listener: (payload: unknown) => void) => {
            let set = listeners.get(event);
            if (!set) {
              set = new Set();
              listeners.set(event, set);
            }
            set.add(listener);
            return () => {
              set?.delete(listener);
            };
          },
        },
        opener: { openUrl: async () => undefined },
      };
    });
    await openDevicesPage(page, {
      serverId: daemon.serverId,
      endpoint: `unix://${ownerEndpoint}`,
    });
    await page.setViewportSize({ width: 320, height: 568 });
    await openCompactPairDeviceModal(page);
    const section = page.getByTestId("remote-access-section");
    const initialize = section.getByRole("button", {
      name: "Enable controlled-only mode and pair a manager",
      exact: true,
    });
    await expect(initialize).toBeVisible();
    await writeFile(configPath, "{invalid json");
    await initialize.click();
    await expect(section.getByRole("alert")).toContainText("Invalid JSON");
    await expect(initialize).toBeEnabled();
    await writeFile(configPath, originalConfig);
    await initialize.click();
    const qr = section.getByRole("img", { name: "Remote access pairing QR code" });
    await expect(qr).toBeVisible();
    await expect(section.getByRole("alert")).toHaveCount(0);
    await expect(
      section.getByText(
        "This computer can operate locally and receive remote connections. Outbound control is locked by its manager.",
        { exact: true },
      ),
    ).toBeVisible();
    const link = await section.getByText(/^https?:\/\/.*\/#offer=/).textContent();
    const offer = JSON.parse(
      Buffer.from(link!.split("#offer=")[1]!, "base64url").toString(),
    ) as ConnectionOffer;
    expect(new URL(link!).origin).toBe("https://app.clawmuse.com");
    expect(new URL(link!).pathname).toBe("/");
    expect(offer?.requiresAuthorization).toBe(true);
    expect(offer?.pairing).toHaveProperty("token");
    await qr.scrollIntoViewIfNeeded();
    await expect(qr).toBeInViewport({ ratio: 0.999 });
    await page.screenshot({ path: testInfo.outputPath("controlled-only-pairing.png") });
    let pendingId = "";
    const Client = await loadDaemonClientConstructor<DaemonClientConfig, DaemonClient>();
    const manager = new Client({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      webSocketFactory: createNodeWebSocketFactory(),
      clientId: "browser-approved-manager",
      controllerCredential: {
        token: randomBytes(32).toString("base64url"),
        invitation: offer!.pairing!.token,
        label: "Test phone",
      },
      onPairingPending: (pending) => {
        pendingId = pending.controllerId;
      },
      reconnect: { enabled: false },
    });
    clients.push(manager);
    const connect = manager.connect();
    await expect.poll(() => pendingId).not.toBe("");
    await expect(section.getByText("Test phone · Manager", { exact: true })).toBeVisible();
    await expect(qr).toHaveCount(0);
    await section.getByRole("button", { name: "Allow persistent access", exact: true }).click();
    await connect;
    expect((await manager.getRemoteAccessState()).state.canManage).toBe(true);
    await expect(section.getByRole("button", { name: "Revoke access", exact: true })).toBeVisible();
    await expect(
      section.getByRole("button", {
        name: "Allow this computer to control other computers",
        exact: true,
      }),
    ).toHaveCount(0);
    // A fresh browser reaches host confirmation from the published fragment format without login.
    const context = await browser.newContext();
    try {
      const guest = await context.newPage();
      await guest.goto(`http://localhost:${process.env.E2E_METRO_PORT}/${new URL(link!).hash}`);
      await expect(guest.getByTestId("host-confirmation-server-id")).toHaveText(daemon.serverId);
      await expect(guest.getByTestId("host-confirmation-relay")).toHaveText(offer.relay.endpoint);
      await guest.getByTestId("host-confirmation-cancel").click();
      await expect(guest.getByTestId("host-confirmation")).toHaveCount(0);
    } finally {
      await context.close();
    }
  } finally {
    for (const ws of localSockets.values()) ws.close();
    localSockets.clear();
    for (const client of clients) await client.close();
    await daemon.close();
  }
});
