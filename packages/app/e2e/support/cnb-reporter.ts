import type { FullResult, Reporter, Suite, TestCase } from "@playwright/test/reporter";
import { relative } from "node:path";

const outcomeStatus = {
  expected: "passed",
  unexpected: "failed",
  flaky: "flaky",
  skipped: "skipped",
} as const;

export default class CnbReporter implements Reporter {
  private cases: TestCase[] = [];
  private root = "";

  onBegin(config: { rootDir: string }, suite: Suite) {
    this.root = config.rootDir;
    this.cases = suite.allTests();
  }

  onEnd(result: FullResult) {
    const counts = { passed: 0, failed: 0, flaky: 0, skipped: 0, incomplete: 0 };
    for (const test of this.cases) {
      const last = test.results.at(-1);
      const status =
        !last || last.status === "interrupted" ? "incomplete" : outcomeStatus[test.outcome()];
      counts[status]++;
      if (status === "failed" || status === "flaky" || status === "incomplete") {
        console.log(
          "CNB_BROWSER_CASE " +
            JSON.stringify({
              status,
              file: relative(this.root, test.location.file).replaceAll("\\", "/"),
              line: test.location.line,
              title: test.titlePath().slice(3).join(" › "),
            }),
        );
      }
    }
    console.log(
      "CNB_BROWSER_SUMMARY " +
        JSON.stringify({ status: result.status, durationMs: result.duration, ...counts }),
    );
  }
}
