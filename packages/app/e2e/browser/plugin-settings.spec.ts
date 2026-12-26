import { buildPluginsRoute } from "@/utils/host-routes";
import { settingsRpc } from "@getpaseo/plugin";
import { expect } from "../support/fixtures";
import { approveClientPluginsInUi } from "../support/helpers/plugin-execution-approval";
import {
  expectPluginOff,
  openPluginPage,
  pluginRow,
  turnPluginOff,
} from "../support/helpers/plugin-gallery";
import { approveSettingsExamplePlugins, test } from "../support/helpers/plugin-settings";

for (const width of [1280, 390]) {
  test(`official translation requires explicit CLI and model selection at width ${width}`, async ({
    page,
    settingsPlugin,
  }, info) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 844 });
    const pluginId = "conversation-translation";
    try {
      await page.goto(buildPluginsRoute());
      await approveSettingsExamplePlugins(page);
      const row = pluginRow(page, pluginId);
      await expect(
        row.getByText("Official · included with ClawMuse", { exact: true }),
      ).toBeVisible();
      await expectPluginOff(page, "会话翻译");
      await page.screenshot({ path: info.outputPath("translation-disabled.png") });
      await row.getByRole("switch").click();
      await approveClientPluginsInUi(page, [pluginId]);
      await openPluginPage(page, "会话翻译", pluginId);
      await expect(page.getByTestId("combined-model-selector")).toBeVisible();
      await expect(page.getByRole("textbox", { name: "翻译模型", exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "测试翻译", exact: true })).toBeDisabled();
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await expect(page.getByText("请选择翻译工具", { exact: true }).last()).toBeVisible();
      await page.getByTestId("combined-model-selector").click();
      await page.getByTestId("model-provider-codex").click();
      const model = page.locator('[data-testid^="model-row-codex-"]').first();
      await expect(model).toBeVisible();
      const modelId = (await model.getAttribute("data-testid"))!.slice("model-row-codex-".length);
      await page.screenshot({ path: info.outputPath("translation-model-picker.png") });
      await model.click();
      const selection = await page.getByTestId("combined-model-selector").innerText();
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await expect(page.getByText("翻译模型已保存", { exact: true })).toBeVisible();
      await expect(page.getByText(`codex · ${modelId}`, { exact: true })).toBeVisible();
      await page
        .getByRole("button", { name: width < 720 ? "Back" : "Back to plugins", exact: true })
        .filter({ visible: true })
        .last()
        .click();
      await openPluginPage(page, "会话翻译", pluginId);
      await expect(page.getByTestId("combined-model-selector")).toHaveText(selection);
      await page
        .getByRole("button", { name: width < 720 ? "Back" : "Back to plugins", exact: true })
        .filter({ visible: true })
        .last()
        .click();
      await turnPluginOff(page, "会话翻译");
      await pluginRow(page, pluginId).getByRole("switch").click();
      await openPluginPage(page, "会话翻译", pluginId);
      await expect(page.getByTestId("combined-model-selector")).toHaveText(selection);
      await page.screenshot({ path: info.outputPath("translation-selected-model.png") });
    } finally {
      await settingsPlugin.disablePlugin(pluginId);
      await settingsPlugin.enablePlugin(pluginId);
      const contract = settingsRpc("translation");
      const state = contract.read.output.parse(
        await settingsPlugin.invokePluginRpc(pluginId, contract.read.name, {}),
      );
      if (state.status === "ready")
        await settingsPlugin.invokePluginRpc(pluginId, contract.reset.name, {
          revision: state.revision,
        });
      await settingsPlugin.disablePlugin(pluginId);
    }
  });
}
