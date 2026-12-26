import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { getServerId } from "../support/helpers/server-id";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import {
  composerLocator,
  expectComposerText,
  expectComposerVisible,
  submitMessage,
} from "../support/helpers/composer";
import {
  expectSettingsHeader,
  openHostSection,
  openSettingsHost,
} from "../support/helpers/settings";

async function openMetadataGenerationSettings(page: Page) {
  const serverId = getServerId();
  await gotoAppShell(page);
  await openSettings(page);
  await openSettingsHost(page, serverId);
  await openHostSection(page, serverId, "workspaces");
  await expectSettingsHeader(page, "Workspaces");
  await expect(page.getByTestId("metadata-generation-settings-info")).toBeVisible();
}

async function openManualMetadataModelPicker(page: Page) {
  const section = page.getByTestId("metadata-generation-settings");
  await section.getByRole("button", { name: "Manual", exact: true }).click();
  await section
    .getByRole("button", { name: /Select model/ })
    .first()
    .click();
}

test("chooses a metadata model and can return to automatic selection", async ({
  page,
}, testInfo) => {
  await openMetadataGenerationSettings(page);
  const section = page.getByTestId("metadata-generation-settings");

  // The section explains itself through the header's info tooltip, not a paragraph.
  await expect(page.getByTestId("metadata-generation-settings-info")).toHaveAccessibleName(
    "About Auxiliary models",
  );
  await expect(section.getByRole("button", { name: "Automatic", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.screenshot({
    path: testInfo.outputPath("metadata-automatic.png"),
    fullPage: true,
  });

  await openManualMetadataModelPicker(page);
  const modelPicker = page.getByRole("dialog");
  await modelPicker.getByText("Mock Load Test", { exact: true }).click();
  await expect(modelPicker.getByText("Ten second stream", { exact: true })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("metadata-model-picker.png"),
    fullPage: true,
  });
  await modelPicker.getByText("Ten second stream", { exact: true }).click();

  await expect(section.getByRole("button", { name: /Ten second stream/ })).toBeVisible();
  await page.reload();
  await expect(section.getByRole("button", { name: "Manual", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(section.getByRole("button", { name: /Ten second stream/ })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("metadata-manual-persisted.png"),
    fullPage: true,
  });

  await section.getByRole("button", { name: "Automatic", exact: true }).click();
  await page.reload();

  await expect(section.getByRole("button", { name: "Automatic", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(section.getByRole("button", { name: /Ten second stream/ })).toHaveCount(0);
});

test("synchronizes prediction preferences without clearing the auxiliary model chain", async ({
  page,
}, testInfo) => {
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const previousConfig = (await client.getDaemonConfig()).config.metadataGeneration;
  const providers = [{ provider: "mock", model: "ten-second-stream" }];
  try {
    await client.patchDaemonConfig({ metadataGeneration: { providers, promptPredictions: true } });
    await openMetadataGenerationSettings(page);
    const toggle = page.getByRole("switch", { name: "Next-message predictions" });
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await toggle.click();
    await expect
      .poll(async () => (await client.getDaemonConfig()).config.metadataGeneration)
      .toEqual({ providers, promptPredictions: false });
    await client.patchDaemonConfig({ metadataGeneration: { promptPredictions: true } });
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await page.screenshot({
      path: testInfo.outputPath("auxiliary-models-predictions.png"),
      fullPage: true,
    });
  } finally {
    await client.patchDaemonConfig({ metadataGeneration: previousConfig });
    await client.close();
  }
});

test("replaces only the first configured metadata model", async ({ page }) => {
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const previousConfig = await client.getDaemonConfig();

  try {
    await client.patchDaemonConfig({
      metadataGeneration: {
        providers: [
          { provider: "mock", model: "five-minute-stream" },
          { provider: "mock", model: "thirty-minute-stream" },
        ],
      },
    });
    await openMetadataGenerationSettings(page);

    const section = page.getByTestId("metadata-generation-settings");
    await expect(section.getByRole("button", { name: "Manual", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await openManualMetadataModelPicker(page);
    await page.getByRole("dialog").getByText("Ten second stream", { exact: true }).click();

    await expect
      .poll(async () => (await client.getDaemonConfig()).config.metadataGeneration.providers)
      .toEqual([
        { provider: "mock", model: "ten-second-stream" },
        { provider: "mock", model: "thirty-minute-stream" },
      ]);
  } finally {
    try {
      await client.patchDaemonConfig({
        metadataGeneration: {
          providers: previousConfig.config.metadataGeneration.providers,
        },
      });
    } finally {
      await client.close().catch(() => undefined);
    }
  }
});

for (const width of [1280, 390]) {
  test(`accepts a prompt prediction as an editable draft at width ${width}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 960 });
    const frames: Array<{ direction: string; message: unknown }> = [];
    page.on("websocket", (socket) => {
      const record = (direction: string, payload: string | Buffer) => {
        try {
          const envelope = JSON.parse(String(payload));
          const message = envelope.message ?? envelope;
          if (
            [
              "agent.prompt.predict.request",
              "agent.prompt.predict.response",
              "agent_stream",
              "status",
            ].includes(message.type)
          )
            frames.push({ direction, message });
        } catch {
          /* Only retain decoded session messages. */
        }
      };
      socket.on("framesent", ({ payload }) => record("request", payload));
      socket.on("framereceived", ({ payload }) => record("response", payload));
    });
    const source = await seedMockAgentWorkspace({
      repoPrefix: "prompt-prediction-",
      title: "Predict next message",
      featureValues: {
        mockAssistantResponse: "Fixed the login page. Regression tests can follow.",
      },
    });
    const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previous = (await client.getDaemonConfig()).config.metadataGeneration;
    try {
      await client.patchDaemonConfig({
        metadataGeneration: {
          providers: [{ provider: "mock", model: "e2e-fast-stream" }],
          promptPredictions: true,
        },
      });
      await openAgentRoute(page, { agentId: source.agentId, workspaceId: source.workspaceId });
      await expectComposerVisible(page);
      await submitMessage(page, "Fix the login page");
      const suggestion = page.getByTestId("accept-prompt-prediction");
      await expect(suggestion).toBeVisible({ timeout: 20_000 });
      await expect(suggestion).toContainText("Add regression tests for this change");
      await page.screenshot({
        path: testInfo.outputPath(`prompt-prediction-${width}.png`),
        fullPage: true,
      });
      const input = composerLocator(page);
      const messages = await page.getByTestId("user-message").count();
      if (width === 1280) {
        await input.fill("Keep my draft");
        await expect(suggestion).toBeHidden();
        await input.press("Tab");
        await expectComposerText(input, "Keep my draft");
        await input.fill("");
        await expect(suggestion).toBeVisible();
        await input.press("Shift+Tab");
        await expectComposerText(input, "");
        await input.focus();
        await input.press("Tab");
      } else {
        await suggestion.click();
      }
      await expectComposerText(input, "Add regression tests for this change");
      await expect(input).toBeFocused();
      await expect(suggestion).toBeHidden();
      await expect(page.getByTestId("user-message")).toHaveCount(messages);
    } finally {
      await testInfo.attach("prediction-rpc", {
        body: JSON.stringify(frames, null, 2),
        contentType: "application/json",
      });
      await page.screenshot({
        path: testInfo.outputPath("prediction-final-state.png"),
        fullPage: true,
      });
      await client.patchDaemonConfig({ metadataGeneration: previous });
      await client.close();
      await source.cleanup();
    }
  });
}

test("saves and clears host-wide metadata instructions without overwriting providers", async ({
  page,
}, testInfo) => {
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const previousConfig = await client.getDaemonConfig();

  try {
    await client.patchDaemonConfig({
      metadataGeneration: {
        providers: [{ provider: "mock", model: "ten-second-stream" }],
        instructions: "",
      },
    });
    await openMetadataGenerationSettings(page);

    const instructionsRow = page.getByTestId("metadata-generation-instructions-row");
    await expect(instructionsRow).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("metadata-instructions-tucked-empty.png"),
      fullPage: true,
    });

    await instructionsRow.click();

    const instructionsSheet = page.getByTestId("metadata-generation-instructions-sheet");
    const instructionsInput = page.getByTestId("metadata-generation-instructions-input");
    const saveButton = page.getByTestId("metadata-generation-instructions-save");

    await expect(instructionsSheet).toBeVisible();
    await expect(saveButton).toBeDisabled();
    await page.screenshot({
      path: testInfo.outputPath("metadata-instructions-sheet-empty.png"),
      fullPage: true,
      animations: "disabled",
    });

    await instructionsInput.fill("Write in Simplified Chinese. Do not use em dashes.");
    await expect(saveButton).toBeEnabled();
    await saveButton.click();

    await expect(instructionsSheet).toHaveCount(0);
    await expect
      .poll(async () => (await client.getDaemonConfig()).config.metadataGeneration)
      .toMatchObject({
        providers: [{ provider: "mock", model: "ten-second-stream" }],
        instructions: "Write in Simplified Chinese. Do not use em dashes.",
      });

    await page.reload();
    await expect(
      page
        .getByTestId("metadata-generation-instructions-row")
        .getByText("Write in Simplified Chinese. Do not use em dashes."),
    ).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("metadata-instructions-tucked-saved.png"),
      fullPage: true,
    });

    // Verify compact layout keeps the tucked row and bottom sheet clean.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("metadata-generation-instructions-row")).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("metadata-instructions-compact-row.png"),
      fullPage: true,
    });
    await page.getByTestId("metadata-generation-instructions-row").click();
    await expect(page.getByTestId("metadata-generation-instructions-input")).toHaveValue(
      "Write in Simplified Chinese. Do not use em dashes.",
    );
    await page.screenshot({
      path: testInfo.outputPath("metadata-instructions-compact-sheet.png"),
      fullPage: true,
    });

    await page.getByTestId("metadata-generation-instructions-input").fill("");
    await expect(page.getByTestId("metadata-generation-instructions-save")).toBeEnabled();
    await page.getByTestId("metadata-generation-instructions-save").click();

    await expect(page.getByTestId("metadata-generation-instructions-sheet")).toHaveCount(0);
    await expect
      .poll(async () => {
        const { providers, instructions } = (await client.getDaemonConfig()).config
          .metadataGeneration;
        return { providers, instructions };
      })
      .toEqual({
        providers: [{ provider: "mock", model: "ten-second-stream" }],
        instructions: undefined,
      });
  } finally {
    try {
      await client.patchDaemonConfig({
        metadataGeneration: {
          providers: previousConfig.config.metadataGeneration.providers,
          instructions: previousConfig.config.metadataGeneration.instructions ?? "",
        },
      });
    } finally {
      await client.close().catch(() => undefined);
    }
  }
});
