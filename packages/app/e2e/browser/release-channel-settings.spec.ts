import { expect, test } from "../support/fixtures";
import {
  chooseReleaseChannel,
  openDesktopUpdateSettings,
  releaseChannelRow,
  storedReleaseChannel,
} from "../support/helpers/release-channel";

test("switching between Stable and Beta updates the desktop release channel", async ({ page }) => {
  await openDesktopUpdateSettings(page);
  await expect(
    releaseChannelRow(page).getByRole("button", { name: "Stable", exact: true }),
  ).toHaveAttribute("aria-selected", "true");

  await chooseReleaseChannel(page, "Beta");
  await expect.poll(() => storedReleaseChannel(page)).toBe("beta");
  await expect(
    releaseChannelRow(page).getByRole("button", { name: "Beta", exact: true }),
  ).toHaveAttribute("aria-selected", "true");

  await chooseReleaseChannel(page, "Stable");
  await expect.poll(() => storedReleaseChannel(page)).toBe("stable");
  await expect(
    releaseChannelRow(page).getByRole("button", { name: "Stable", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
});

test("a stored Beta preference stays selected as Beta", async ({ page }) => {
  await openDesktopUpdateSettings(page, { releaseChannel: "beta" });

  await expect(
    releaseChannelRow(page).getByRole("button", { name: "Beta", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
});
