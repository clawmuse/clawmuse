import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { buildNewWorkspaceRoute } from "@/utils/host-routes";
import brand from "../../../../branding/brand.json";
import appPackage from "../../package.json";
import { expect, test } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { addConnectedHostAndReload } from "../support/helpers/hosts";
import { getServerId } from "../support/helpers/server-id";
import { openHostPlugins } from "../support/helpers/plugin-gallery";
import { openCompactSettings, selectSettingsHost } from "../support/helpers/settings";
import { startHostDaemon } from "../support/helpers/versioned-host-daemon";

for (const width of [390, 1280]) {
  test(`browses the ClawMuse reviewed directory at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const directoryBody = await readFile(
      path.resolve(__dirname, "../../../website/clawmuse/public/registry/index.json"),
    );
    const registry: typeof import("@getpaseo/protocol/plugin-registry") = await import(
      pathToFileURL(path.resolve(__dirname, "../../../protocol/dist/plugin-registry.js")).href
    );
    const catalog = registry.PluginRegistryIndexSchema.parse(JSON.parse(directoryBody.toString()));
    expect(catalog.registry.url).toBe(brand.pluginRegistryUrl);

    const directoryServer = createServer((_request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(directoryBody);
    });
    await new Promise<void>((resolve) => directoryServer.listen(0, "127.0.0.1", resolve));
    const address = directoryServer.address();
    if (!address || typeof address === "string") throw new Error("Missing directory address");
    const directoryHost = await startHostDaemon({
      version: appPackage.version,
      pluginRegistryUrl: `http://127.0.0.1:${address.port}`,
    });

    const upstreamRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().startsWith("https://getpaseo.github.io/plugins"))
        upstreamRequests.push(request.url());
    });
    try {
      await gotoAppShell(page);
      await addConnectedHostAndReload(page, {
        serverId: directoryHost.serverId,
        port: directoryHost.port,
        label: "ClawMuse registry",
      });
      if (width < 600)
        await openCompactSettings(page, buildNewWorkspaceRoute({ serverId: getServerId() }));
      else await openSettings(page);
      await selectSettingsHost(page, directoryHost.serverId);
      await openHostPlugins(page);

      const browseTab = page.getByRole("button", { name: "Browse", exact: true });
      await expect(browseTab).toHaveAttribute("aria-selected", "true");
      await page.getByRole("textbox", { name: "Search plugins", exact: true }).fill("Device");
      const listed = page
        .getByTestId("plugin-listing-clawmuse/device-preview")
        .filter({ visible: true });
      await expect(listed).toBeVisible();
      await expect(listed).toContainText("Device preview");
      expect(upstreamRequests).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`directory-${width}.png`) });
    } finally {
      await directoryHost.dispose();
      await new Promise<void>((resolve, reject) => {
        directoryServer.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  });
}
