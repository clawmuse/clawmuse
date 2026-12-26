import { expect, test } from "../support/fixtures";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import {
  goBackInSettings,
  openCompactSettings,
  openSettingsHostSection,
  openSettingsSection,
  seedSavedSettingsHosts,
  selectSettingsHost,
} from "../support/helpers/settings";
import { getServerId } from "../support/helpers/server-id";
import { buildNewWorkspaceRoute } from "@/utils/host-routes";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";

test.describe("Settings host selection", () => {
  test.describe.configure({ timeout: 180_000 });

  test("keeps the chosen host across compact settings and saves its realtime assistant", async ({
    page,
  }) => {
    const remote = await startIsolatedHostDaemon("settings-voice-remote");
    const primary = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const remoteClient = await connectNewWorkspaceDaemonClient({
      port: remote.port,
      ownProjects: false,
    });
    const primaryBefore = (await primary.getDaemonConfig()).config.speech?.assistant;
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await seedSavedSettingsHosts(page, [
        {
          serverId: getServerId(),
          label: "Primary host",
          endpoint: `127.0.0.1:${getE2EDaemonPort()}`,
        },
        { serverId: remote.serverId, label: "Voice host", endpoint: `127.0.0.1:${remote.port}` },
      ]);
      await page.reload();
      await openCompactSettings(page, buildNewWorkspaceRoute({ serverId: getServerId() }));
      await selectSettingsHost(page, remote.serverId);
      await expect(
        page.getByTestId("settings-host-picker").getByRole("img", { name: "Online" }),
      ).toBeVisible({ timeout: 30_000 });
      await openSettingsHostSection(page, remote.serverId, "voice");
      await expect(page.getByTestId("assistant-settings")).toBeVisible();
      await page.getByTestId("assistant-minutes").fill("90");
      await page.getByTestId("assistant-save").click();
      await expect
        .poll(
          async () =>
            (await remoteClient.getDaemonConfig()).config.speech?.assistant?.maxSessionMinutes,
        )
        .toBe(90);
      expect((await primary.getDaemonConfig()).config.speech?.assistant).toEqual(primaryBefore);
      await goBackInSettings(page);
      await openSettingsSection(page, "appearance");
      await goBackInSettings(page);
      await openSettingsHostSection(page, remote.serverId, "voice");
      await expect(page.getByTestId("assistant-minutes")).toHaveValue("90");
    } finally {
      await remoteClient.close();
      await primary.close();
      await remote.close();
    }
  });
});
