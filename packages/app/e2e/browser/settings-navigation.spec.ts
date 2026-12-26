import { test, expect } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { openSettingsSection } from "../support/helpers/settings";

test.describe("Settings legal footer", () => {
  test("login footer shows the legal notice and working policy links", async ({
    page,
  }, testInfo) => {
    await gotoAppShell(page);
    await openSettings(page);
    await openSettingsSection(page, "chat");

    const policy = page.getByTestId("privacy-policy-row");
    const terms = page.getByTestId("privacy-terms-row");
    await expect(page.getByTestId("privacy-sharing-row")).toHaveCount(0);
    await expect(policy.getByText("Privacy policy", { exact: true })).toBeVisible();
    await expect(terms.getByText("Terms of service", { exact: true })).toBeVisible();

    const policyOpened = page.waitForEvent("popup");
    await policy.getByRole("button", { name: "Open", exact: true }).click();
    const policyPage = await policyOpened;
    await expect(policyPage).toHaveURL(/^https:\/\/clawmuse\.com\/privacy\/?$/);
    await policyPage.close();

    const termsOpened = page.waitForEvent("popup");
    await terms.getByRole("button", { name: "Open", exact: true }).click();
    const termsPage = await termsOpened;
    await expect(termsPage).toHaveURL(/^https:\/\/clawmuse\.com\/terms\/?$/);
    await termsPage.close();

    await openSettingsSection(page, "general");
    const notice = page.getByTestId("clawmuse-login-notice");
    await notice.scrollIntoViewIfNeeded();
    await expect(notice).toContainText("By signing in or creating an account");
    const submit = page.getByTestId("clawmuse-sign-in");
    const noticeBox = await notice.boundingBox();
    const submitBox = await submit.boundingBox();
    expect(noticeBox!.y).toBeGreaterThan(submitBox!.y + submitBox!.height);
    for (const [name, url] of [
      ["Terms of service", /^https:\/\/clawmuse\.com\/terms\/?$/],
      ["Privacy policy", /^https:\/\/clawmuse\.com\/privacy\/?$/],
    ] as const) {
      const opened = page.waitForEvent("popup");
      await notice.getByRole("link", { name, exact: true }).click();
      const legalPage = await opened;
      await expect(legalPage).toHaveURL(url);
      await legalPage.close();
    }
    await page.screenshot({ path: testInfo.outputPath("login-legal-footer.png") });
    await page.getByTestId("clawmuse-switch-auth-mode").click();
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("By signing in or creating an account");
    await expect(page.getByTestId("ai-agreement-dialog")).toHaveCount(0);
  });
});
