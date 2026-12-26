import { expect, metroTest as test } from "../support/fixtures";
import { startupScenario } from "../support/helpers/startup-dsl";

test("a new user in the browser sees ClawMuse sign-in and can open Settings", async ({ page }) => {
  const startup = await startupScenario(page).asNewUser().openRoot();
  await startup.expectsWelcomeScreen();

  await expect(page.getByTestId("welcome-screen")).toBeVisible();
  await expect(page.getByTestId("welcome-open-settings")).toBeVisible();
  await page.getByTestId("welcome-open-settings").click();
  await expect(page).toHaveURL(/\/settings/);
});

test("the desktop app without its own daemon shows the welcome screen and Settings entry", async ({
  page,
}) => {
  const startup = await startupScenario(page).asNewUser().asDesktopClient().openRoot();
  await startup.expectsWelcomeScreen();

  await expect(page.getByTestId("welcome-open-settings")).toBeVisible();
});
