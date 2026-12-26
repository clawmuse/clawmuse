import { test } from "../support/fixtures";
import { verifyUsageAutoResumeQueue } from "../support/helpers/usage-auto-resume";

// Keep unrelated prompt predictions from changing the composer while it is being measured.
test.use({
  e2eDaemonConfig: { version: 1, agents: { metadataGeneration: { promptPredictions: false } } },
});

test("usage auto resume composer queue persists text and retains failed saves", async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  await verifyUsageAutoResumeQueue(page, info);
});
